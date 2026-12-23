import { z } from "zod";
import type { Queryable } from "../db/client.js";
import { notFound } from "../domain/errors.js";
import { distanceKm, travelMinutes } from "../domain/geo.js";
import { dishAllergens, normaliseAllergens, normaliseDiet, stricterDiet, violations } from "../domain/guardrails.js";
import { safeDescription } from "../domain/sanitize.js";
import type { Constraints, Dish, Restaurant, User } from "../domain/types.js";

export const RESTAURANT_COLUMNS = "id, name, city, cuisine, lat, lng, rating, open_hours, is_open, price_band";
export const DISH_COLUMNS = "id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating";

export const searchInput = z.object({
  query: z.string().max(100).optional().describe("Words from a dish name, such as 'paneer biryani'. Leave out for a general search."),
  restaurant: z.string().max(80).optional().describe("Restaurant name or id, when the user named one."),
  cuisine: z.string().max(40).optional().describe("One of: South Indian, North Indian, Chinese, Biryani, Street Food, Desserts, Healthy, Seafood."),
  veg: z.boolean().optional().describe("true for vegetarian dishes only. The user's own diet always applies as well."),
  max_price: z.number().positive().optional().describe("Highest price for one dish, in rupees. The user's default budget applies when this is left out."),
  min_rating: z.number().min(0).max(5).optional().describe("Lowest restaurant rating."),
  max_eta_minutes: z.number().positive().optional().describe("Longest delivery time: preparation plus travel."),
  min_spice: z.number().int().min(0).max(5).optional().describe("0 to 5. Use 3 or more for spicy."),
  max_spice: z.number().int().min(0).max(5).optional().describe("0 to 5. Use 2 or less for mild."),
  avoid_allergens: z.array(z.string().max(40)).max(20).optional().describe("Allergens the user mentioned, on top of the profile."),
  diet: z.string().max(20).optional().describe("A stricter diet than the profile for this search: veg, eggetarian or jain."),
  include_closed: z.boolean().optional().describe("Also list closed restaurants. They can't take orders."),
  sort_by: z.enum(["rating", "price", "eta"]).optional(),
  limit: z.number().int().min(1).max(20).optional().describe("Number of restaurants. Default 5."),
});
export type SearchInput = z.infer<typeof searchInput>;

const CUISINE_WORDS: [RegExp, string][] = [
  [/south/i, "South Indian"], [/north|punjabi|mughlai/i, "North Indian"], [/chin|asian/i, "Chinese"], [/biryani/i, "Biryani"],
  [/street|chaat|snack/i, "Street Food"], [/dessert|sweet|mithai/i, "Desserts"], [/health|salad|light/i, "Healthy"], [/sea ?food|coastal/i, "Seafood"],
];
export const normaliseCuisine = (raw: string) => CUISINE_WORDS.find(([p]) => p.test(raw))?.[1] ?? raw;

const words = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((w) => (w.length > 3 ? w.replace(/s$/, "") : w));
const matchesAll = (text: string, wanted: string[]) => {
  const have = words(text);
  return wanted.every((w) => have.includes(w));
};

export function describeDish(dish: Dish, who: Constraints, travel: number, isOpen = true) {
  const problems = violations(dish, who).map((v) => v.message);
  if (!isOpen) problems.push("restaurant is closed");
  return {
    id: dish.id, name: dish.name, price: dish.price, veg_type: dish.veg_type, jain_friendly: dish.jain_friendly, spice_level: dish.spice_level,
    allergens: dishAllergens(dish), rating: dish.rating, prep_minutes: dish.prep_minutes, eta_minutes: dish.prep_minutes + travel,
    orderable: problems.length === 0, blocked_reasons: problems,
  };
}

export function describeRestaurant(r: Restaurant, user: User) {
  return {
    id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, description: safeDescription(r), rating: r.rating, price_band: r.price_band,
    open_hours: r.open_hours, is_open: r.is_open, delivers_to_you: r.city === user.city,
    distance_km: Math.round(distanceKm(r, user) * 10) / 10, travel_minutes: travelMinutes(r, user),
  };
}

type Row = Dish & { r: Restaurant };

export async function searchRestaurants(db: Queryable, user: User, input: SearchInput) {
  const who: Constraints = {
    diet: stricterDiet(stricterDiet(user.diet, input.veg ? "veg" : null), input.diet ? normaliseDiet(input.diet) : null),
    allergens: [...new Set([...user.allergens, ...normaliseAllergens(input.avoid_allergens ?? [])])],
  };
  const maxPrice = input.max_price ?? user.budget ?? undefined;
  const cuisine = input.cuisine ? normaliseCuisine(input.cuisine) : undefined;
  const queryWords = words(input.query ?? "");
  const restaurantWords = words(input.restaurant ?? "");

  const restaurants = await db.query<Restaurant>(`SELECT ${RESTAURANT_COLUMNS} FROM restaurants WHERE city = $1`, [user.city]);
  const byId = new Map(restaurants.map((r) => [r.id, r]));
  const dishes = await db.query<Dish>(
    `SELECT ${DISH_COLUMNS.split(", ").map((c) => `d.${c}`).join(", ")} FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city = $1`,
    [user.city],
  );
  const travel = new Map(restaurants.map((r) => [r.id, travelMinutes(r, user)]));

  // Each filter has a name, so that an empty result can say which one to relax.
  const filters: Record<string, (row: Row) => boolean> = {
    query: (d) => !queryWords.length || matchesAll(`${d.name} ${d.r.cuisine}`, queryWords),
    restaurant: (d) => !restaurantWords.length || d.r.id === input.restaurant?.trim().toUpperCase() || matchesAll(d.r.name, restaurantWords),
    cuisine: (d) => !cuisine || d.r.cuisine.toLowerCase() === cuisine.toLowerCase(),
    max_price: (d) => maxPrice === undefined || d.price <= maxPrice,
    min_rating: (d) => input.min_rating === undefined || d.r.rating >= input.min_rating,
    max_eta_minutes: (d) => input.max_eta_minutes === undefined || d.prep_minutes + travel.get(d.r.id)! <= input.max_eta_minutes,
    spice: (d) => d.spice_level >= (input.min_spice ?? 0) && d.spice_level <= (input.max_spice ?? 5),
    open_now: (d) => d.r.is_open || !!input.include_closed,
  };
  const rows: Row[] = dishes.map((d) => ({ ...d, r: byId.get(d.restaurant_id)! }));
  const passes = (row: Row, except?: string) => Object.entries(filters).every(([name, test]) => name === except || test(row));

  const matched = rows.filter((row) => passes(row));
  const safe = matched.filter((row) => !violations(row, who).length);
  const hidden = matched.filter((row) => violations(row, who).length);
  const hiddenReasons = [...new Set(hidden.flatMap((row) => violations(row, who).map((v) => v.message)))];

  const groups = new Map<string, Row[]>();
  for (const row of safe) groups.set(row.r.id, [...(groups.get(row.r.id) ?? []), row]);
  const sortBy = input.sort_by ?? "rating";
  const eta = (d: Row) => d.prep_minutes + travel.get(d.r.id)!;
  const compare = (a: Row, b: Row) =>
    (sortBy === "price" ? a.price - b.price : sortBy === "eta" ? eta(a) - eta(b) : 0) || b.rating - a.rating || a.price - b.price || a.id.localeCompare(b.id);
  const results = [...groups.values()]
    .map((group) => group.sort(compare))
    .sort((a, b) => Number(b[0]!.r.is_open) - Number(a[0]!.r.is_open) || compare(a[0]!, b[0]!))
    .slice(0, input.limit ?? 5)
    .map((group) => ({
      ...describeRestaurant(group[0]!.r, user),
      match_count: group.length,
      matching_dishes: group.slice(0, 5).map((d) => describeDish(d, who, travel.get(d.r.id)!, d.r.is_open)),
    }));

  const relax = safe.length
    ? []
    : Object.keys(filters)
        .map((name) => ({ filter: name, matches_without_it: rows.filter((row) => passes(row, name) && !violations(row, who).length).length }))
        .filter((r) => r.matches_without_it > 0);

  return {
    restaurants: results,
    total_restaurants: groups.size,
    applied: { city: user.city, diet: who.diet, avoided_allergens: who.allergens, max_price: maxPrice ?? null, cuisine: cuisine ?? null },
    hidden_for_safety: { dishes: hidden.length, reasons: hiddenReasons },
    relax_suggestions: relax,
  };
}

export async function getRestaurant(db: Queryable, id: string) {
  const [restaurant] = await db.query<Restaurant>(`SELECT ${RESTAURANT_COLUMNS} FROM restaurants WHERE id = $1`, [id.trim().toUpperCase()]);
  if (!restaurant) throw notFound(`Restaurant ${id.slice(0, 20)}`);
  return restaurant;
}

/** The full menu. Dishes that this user can't have stay visible, marked with the reason, after the ones they can. */
export async function getMenu(db: Queryable, user: User, restaurantId: string, onlyOrderable = false) {
  const restaurant = await getRestaurant(db, restaurantId);
  const dishes = await db.query<Dish>(`SELECT ${DISH_COLUMNS} FROM dishes WHERE restaurant_id = $1 ORDER BY id`, [restaurant.id]);
  const described = dishes.map((d) => describeDish(d, user, travelMinutes(restaurant, user), restaurant.is_open));
  return {
    restaurant: describeRestaurant(restaurant, user),
    dishes: described.filter((d) => d.orderable || !onlyOrderable).sort((a, b) => Number(b.orderable) - Number(a.orderable)),
  };
}
