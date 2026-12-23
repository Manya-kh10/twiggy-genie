import type { Db, Queryable } from "../db/client.js";
import { DomainError, notFound } from "../domain/errors.js";
import { travelMinutes } from "../domain/geo.js";
import { normaliseAllergens, normaliseDiet, stricterDiet, untrackedAllergens, violations } from "../domain/guardrails.js";
import type { Constraints, Diet, Dish, Restaurant, User } from "../domain/types.js";
import { DISH_COLUMNS, RESTAURANT_COLUMNS } from "./catalog.js";
import { publish } from "./events.js";

export const MAX_QUANTITY = 50;

interface CartRow { restaurant_id: string | null; extra_allergens: string[]; extra_diet: Diet | null; max_total: number | null }
export type CartItem = Dish & { quantity: number; added_by: string };
export interface LoadedCart { restaurant: Restaurant | null; items: CartItem[]; who: Constraints; maxTotal: number | null; total: number }

/** Limits stated in a chat. They hold for the cart until it is ordered. */
export interface CartLimits { avoid_allergens?: string[]; diet?: string; max_total?: number }

/** Locks the user's cart row, so that edits, previews and orders for one user run one after another. */
export async function loadCart(q: Queryable, user: User): Promise<LoadedCart> {
  const [cart] = await q.query<CartRow>("SELECT restaurant_id, extra_allergens, extra_diet, max_total FROM carts WHERE user_id = $1 FOR UPDATE", [user.id]);
  const items = await q.query<CartItem>(
    `SELECT ${DISH_COLUMNS.split(", ").map((c) => `d.${c}`).join(", ")}, i.quantity, i.added_by FROM cart_items i JOIN dishes d ON d.id = i.dish_id WHERE i.user_id = $1 ORDER BY d.id, i.added_by`,
    [user.id],
  );
  const [restaurant] = cart!.restaurant_id ? await q.query<Restaurant>(`SELECT ${RESTAURANT_COLUMNS} FROM restaurants WHERE id = $1`, [cart!.restaurant_id]) : [];
  return {
    restaurant: restaurant ?? null,
    items,
    who: { diet: stricterDiet(user.diet, cart!.extra_diet), allergens: [...new Set([...user.allergens, ...cart!.extra_allergens])].sort() },
    maxTotal: cart!.max_total,
    total: items.reduce((sum, i) => sum + i.price * i.quantity, 0),
  };
}

export function assertServable(dish: Dish, who: Constraints) {
  const [first] = violations(dish, who);
  if (first) {
    throw new DomainError(`${first.code}_BLOCKED`, `${dish.name} can't be added: it ${first.message}. Offer the user a different dish.`, { dish_id: dish.id });
  }
}

export function assertOrderable(restaurant: Restaurant, user: User) {
  if (!restaurant.is_open) throw new DomainError("RESTAURANT_CLOSED", `${restaurant.name} is closed and can't take orders.`, { restaurant_id: restaurant.id });
  if (restaurant.city !== user.city) {
    throw new DomainError("OUT_OF_AREA", `${restaurant.name} is in ${restaurant.city} and can't deliver to ${user.city}.`, { restaurant_id: restaurant.id });
  }
}

export function assertWithinLimit(cart: Pick<LoadedCart, "total" | "maxTotal">) {
  if (cart.maxTotal !== null && cart.total > cart.maxTotal) {
    throw new DomainError("BUDGET_EXCEEDED", `The total would be ₹${cart.total}, over the ₹${cart.maxTotal} limit that the user set for this order.`, { total: cart.total, max_total: cart.maxTotal });
  }
}

async function applyLimits(q: Queryable, user: User, limits: CartLimits) {
  const allergens = normaliseAllergens(limits.avoid_allergens ?? []);
  const diet = limits.diet ? normaliseDiet(limits.diet) : null;
  if (limits.diet && !diet) throw new DomainError("BAD_DIET", "diet must be veg, eggetarian, nonveg or jain.");
  const [row] = await q.query<CartRow>("SELECT * FROM carts WHERE user_id = $1 FOR UPDATE", [user.id]);
  await q.query("UPDATE carts SET extra_allergens = $2, extra_diet = $3, max_total = $4 WHERE user_id = $1", [
    user.id,
    [...new Set([...row!.extra_allergens, ...allergens])],
    diet ? stricterDiet(row!.extra_diet ?? user.diet, diet) : row!.extra_diet,
    limits.max_total === undefined ? row!.max_total : limits.max_total || null,
  ]);
}

export function presentCart(cart: LoadedCart, user: User) {
  const travel = cart.restaurant ? travelMinutes(cart.restaurant, user) : 0;
  const untracked = untrackedAllergens(cart.who.allergens);
  const warnings: string[] = [];
  if (user.budget && cart.total > user.budget) warnings.push(`₹${cart.total} is over the user's default budget of ₹${user.budget}. Tell them.`);
  if (untracked.length) warnings.push(`Menus don't label ${untracked.join(", ")}, so Twiggy can't check for it. Tell the user to ask the restaurant.`);
  return {
    restaurant: cart.restaurant && { id: cart.restaurant.id, name: cart.restaurant.name },
    items: cart.items.map((i) => ({
      dish_id: i.id, name: i.name, quantity: i.quantity, price: i.price, line_total: i.price * i.quantity,
      veg_type: i.veg_type, spice_level: i.spice_level, allergens: i.allergens,
    })),
    total: cart.total,
    eta_minutes: cart.items.length ? Math.max(...cart.items.map((i) => i.prep_minutes)) + travel : null,
    limits: { diet: cart.who.diet, avoided_allergens: cart.who.allergens, max_total: cart.maxTotal },
    warnings,
  };
}
export type CartView = ReturnType<typeof presentCart>;

export const viewCart = (db: Db, user: User) => db.tx(async (q) => presentCart(await loadCart(q, user), user));

/** Who added what, for the person's own screen. Guest names are not sent to a model. */
export async function cartContributors(db: Db, user: User) {
  return db.query<{ dish_id: string; added_by: string; quantity: number }>("SELECT dish_id, added_by, quantity FROM cart_items WHERE user_id = $1 AND added_by <> ''", [user.id]);
}

export interface AddInput extends CartLimits { dish_id: string; quantity?: number; replace_cart?: boolean; replace_dish_id?: string }

export async function addToCart(db: Db, user: User, input: AddInput, addedBy = "") {
  const view = await db.tx(async (q) => {
    await applyLimits(q, user, input);
    if (input.replace_cart) {
      await q.query("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
      await q.query("UPDATE carts SET restaurant_id = NULL WHERE user_id = $1", [user.id]);
    }
    let swappedQuantity: number | undefined;
    if (input.replace_dish_id) {
      const out = await q.query<{ quantity: number }>("DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2 RETURNING quantity", [user.id, input.replace_dish_id.trim().toUpperCase()]);
      if (!out.length) throw notFound(`Dish ${input.replace_dish_id.slice(0, 20)} in the cart`);
      swappedQuantity = out.reduce((sum, i) => sum + i.quantity, 0);
    }
    const [dish] = await q.query<Dish>(`SELECT ${DISH_COLUMNS} FROM dishes WHERE id = $1`, [input.dish_id.trim().toUpperCase()]);
    if (!dish) throw notFound(`Dish ${input.dish_id.slice(0, 20)}`);
    const [restaurant] = await q.query<Restaurant>(`SELECT ${RESTAURANT_COLUMNS} FROM restaurants WHERE id = $1`, [dish.restaurant_id]);
    const before = await loadCart(q, user);

    assertServable(dish, before.who);
    // A limit stated just now also applies to what is already in the cart.
    for (const item of before.items) assertServable(item, before.who);
    assertOrderable(restaurant!, user);
    if (before.restaurant && before.restaurant.id !== dish.restaurant_id) {
      throw new DomainError("DIFFERENT_RESTAURANT", `The cart has items from ${before.restaurant.name}, and an order comes from one restaurant. Ask the user, then set replace_cart to true to start over.`, { cart_restaurant_id: before.restaurant.id });
    }
    const quantity = (before.items.find((i) => i.id === dish.id && i.added_by === addedBy)?.quantity ?? 0) + (input.quantity ?? swappedQuantity ?? 1);
    if (quantity > MAX_QUANTITY) throw new DomainError("TOO_MANY", `At most ${MAX_QUANTITY} of one dish can be ordered at a time.`);
    await q.query(
      `INSERT INTO cart_items (user_id, dish_id, added_by, quantity) VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, dish_id, added_by) DO UPDATE SET quantity = EXCLUDED.quantity`,
      [user.id, dish.id, addedBy, quantity],
    );
    await q.query("UPDATE carts SET restaurant_id = $2 WHERE user_id = $1", [user.id, dish.restaurant_id]);
    const after = await loadCart(q, user);
    assertWithinLimit(after);
    return presentCart(after, user);
  });
  publish(user.id, { type: "cart_changed", by: addedBy || "you" });
  return view;
}

export interface UpdateInput extends CartLimits { dish_id: string; quantity: number }

/** Sets the quantity of a dish that is in the cart. 0 takes it out. */
export async function updateCartItem(db: Db, user: User, input: UpdateInput) {
  const view = await db.tx(async (q) => {
    await applyLimits(q, user, input);
    const id = input.dish_id.trim().toUpperCase();
    const removed = await q.query<{ added_by: string }>("DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2 RETURNING added_by", [user.id, id]);
    if (!removed.length) throw notFound(`Dish ${id.slice(0, 20)} in the cart`);
    if (input.quantity > 0) {
      const [dish] = await q.query<Dish>(`SELECT ${DISH_COLUMNS} FROM dishes WHERE id = $1`, [id]);
      assertServable(dish!, (await loadCart(q, user)).who);
      await q.query("INSERT INTO cart_items (user_id, dish_id, added_by, quantity) VALUES ($1, $2, $3, $4)", [user.id, id, removed.length === 1 ? removed[0]!.added_by : "", input.quantity]);
    }
    await q.query("UPDATE carts SET restaurant_id = NULL WHERE user_id = $1 AND NOT EXISTS (SELECT 1 FROM cart_items WHERE user_id = $1)", [user.id]);
    const after = await loadCart(q, user);
    if (input.quantity > 0) assertWithinLimit(after);
    return presentCart(after, user);
  });
  publish(user.id, { type: "cart_changed", by: "you" });
  return view;
}

/** Empties the cart and drops the limits that were stated for it. */
export async function resetCart(q: Queryable, userId: string) {
  await q.query("DELETE FROM cart_items WHERE user_id = $1", [userId]);
  await q.query("UPDATE carts SET restaurant_id = NULL, extra_allergens = '{}', extra_diet = NULL, max_total = NULL WHERE user_id = $1", [userId]);
}
