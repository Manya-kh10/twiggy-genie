import type { User } from "../domain/types.js";
import { normaliseCuisine } from "../services/catalog.js";
import type { CartView } from "../services/cart.js";
import type { OrderView } from "../services/orders.js";
import { asksToCancel, isPlainYes } from "./policy.js";
import type { Toolbox, ToolError } from "./toolbox.js";
import type { ConversationState } from "./types.js";

/**
 * A planner without a model. It keeps Genie working when no key is set or the provider is down, and gives the evals a
 * free, repeatable baseline. It understands common phrasings in English and Hinglish, and asks when it does not.
 */
const NUMBERS: Record<string, number> = { a: 1, an: 1, one: 1, ek: 1, two: 2, do: 2, couple: 2, three: 3, teen: 3, four: 4, char: 4, five: 5, paanch: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, das: 10, dozen: 12 };
const NUMBER = `(\\d{1,2}|${Object.keys(NUMBERS).filter((n) => n.length > 2).join("|")}|do|ek)`;
const toNumber = (raw: string) => NUMBERS[raw] ?? Number(raw);

const DISH_WORDS = "aloo paratha bhel puri butter chicken chettinad kathi roll chilli paneer chocolate brownie chole bhature crab masala dabeli dal makhani dosa egg biryani fried rice fish fry fruit custard grilled bowl gulab jamun hakka hyderabadi idli sambar jeera kadai kung pao lemon manchurian medu vada millet khichdi mutton mysore noodles pani pav bhaji peanut chikki prawn curry quinoa rasmalai rava upma rogan josh salad schezwan sprouts chaat thali".split(" ");
const CUISINE = /\b(south indian|north indian|punjabi|mughlai|chinese|street food|snacks?|desserts?|sweets?|mithai|meetha|healthy|seafood)\b/;

type Dish = { id: string; name: string; price: number; rating: number; spice_level: number; eta_minutes: number; restaurant: string; cuisine: string };
type Search = {
  restaurants: { name: string; cuisine: string; matching_dishes: Omit<Dish, "restaurant" | "cuisine">[] }[];
  hidden_for_safety: { dishes: number; reasons: string[] };
  relax_suggestions: { filter: string }[];
};

const singular = (w: string) => (w.length > 3 && !DISH_WORDS.includes(w) ? w.replace(/s$/, "") : w);

function parse(message: string) {
  const text = message.toLowerCase().replace(/’/g, "'");
  const restaurant = /\bfrom\s+(?:the\s+)?([a-z][a-z ]*?(?:\s\d+)?)(?=,|\.|$|\s+(?:under|please|for|whatever|with)\b)/.exec(text)?.[1];
  // What the user wants to avoid is not what they want to eat, and "Dosa House" is a place, not a dish.
  const wanted = text.replace(restaurant ? `from ${restaurant}` : "", " ").replace(/\b(no|without|avoid|bina|allergic to)\s+[a-z ]+?(?=,|\.|$|\bunder\b|\bbut\b|\bwith\b)/g, " ").replace(/\b\w+[ -](free|allergy)\b/g, " ");
  const minutes = /\b(\d{2,3})\s*(?:min|mins|minutes)\b/.exec(text);
  const quantity = new RegExp(`\\bfor ${NUMBER}\\b(?!\\s*(?:min|rs|rupee))`).exec(wanted) ?? new RegExp(`\\b${NUMBER}\\s+(?!min|rs|rupee|star)(?:plates? (?:of )?|x )?[a-z]`).exec(wanted.replace(/(under|below|within|budget|₹)\s*\d+/g, " "));
  return {
    text,
    dish: [...new Set(wanted.split(/[^a-z]+/).map(singular).filter((w) => DISH_WORDS.includes(w)))].join(" "),
    cuisine: CUISINE.exec(wanted)?.[1],
    restaurant,
    maxEta: minutes ? Number(minutes[1]) : undefined,
    minSpice: /\b(spicy|teekha|tikha|hot)\b/.test(text) && !/\b(less|not|non)[ -]+(too )?spicy\b/.test(text) ? 3 : undefined,
    maxSpice: /\b(light|mild|less spicy|not (too )?spicy|non[ -]spicy|kam teekha|kam tikha|halka)\b/.test(text) ? 2 : undefined,
    cheap: /\b(cheap|cheapest|sasta|cheaper)\b/.test(text),
    fast: /\b(fast|quick|jaldi|fastest)\b/.test(text),
    meal: /\b(breakfast|lunch|dinner|meal|snack|food|khana|nashta|hungry|bhook)\b/.test(text),
    quantity: quantity ? Math.min(Math.max(toNumber(quantity[1]!), 1), 50) : 1,
  };
}
type Wish = ReturnType<typeof parse>;

export async function planWithRules(tools: Toolbox, state: ConversationState, user: User, message: string, say: (text: string) => void) {
  const { text, ...rest } = parse(message);
  const wish: Wish = { text, ...rest };
  const offer = state.offer;
  state.offer = null;

  if (offer && isPlainYes(message)) {
    const added = await tools.call("add_to_cart", { dish_id: offer.dish_id, quantity: offer.quantity, ...(offer.replace ? { replace_cart: true } : {}) });
    return say(added.ok ? `Added ${offer.quantity} × ${offer.name}.` : explain(added.error));
  }
  if (asksToCancel(message)) {
    const latest = await tools.call<OrderView>("track_order");
    if (!latest.ok) return say("You have no order to cancel.");
    const done = await tools.call<OrderView>("cancel_order", { order_id: latest.data.order_id });
    return say(done.ok ? `Order ${done.data.order_id} is cancelled.` : done.error.message);
  }
  if (/\b(track|status|where('s| is)|kahan|kidhar|how long)\b/.test(text)) {
    const order = await tools.call<OrderView>("track_order");
    return say(order.ok ? `Order ${order.data.order_id} from ${order.data.restaurant.name} is ${order.data.status.toLowerCase().replace(/_/g, " ")}.` : "You have no orders yet.");
  }
  if (/\b(usual|same as last time|reorder|wahi)\b/.test(text)) return suggestUsual(tools, state, say);

  const current = await tools.call<CartView>("view_cart");
  if (!current.ok) return say(current.error.message);
  const cart = current.data;

  if (/\b(checkout|check out|place (the |my )?order|order (it|this) now|preview)\b/.test(text) && cart.items.length) {
    const preview = await tools.call("preview_order");
    return say(preview.ok ? "Here is your order." : preview.error.message);
  }
  if (/\b(show|view|what'?s in|see)\b.*\bcart\b/.test(text)) {
    return say(cart.items.length ? `Your cart from ${cart.restaurant!.name}: ${cart.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")}. The total is ₹${cart.total}.` : "Your cart is empty. What would you like to eat?");
  }

  const edit = readEdit(wish);
  if (edit) return applyEdit(tools, state, cart, edit, say);

  const specific = wish.dish || wish.cuisine || wish.restaurant || wish.meal || wish.minSpice || wish.maxSpice || wish.cheap || wish.fast || wish.maxEta || state.limits.maxTotal;
  if (!specific) {
    return say(`What are you in the mood for? You could name a dish or a cuisine, or say something like "spicy, under ₹300". ${mealIdea()}`);
  }
  await order(tools, state, user, cart, wish, say);
}

const explain = (error: ToolError) =>
  error.code === "BUDGET_EXCEEDED"
    ? `That would come to ₹${error.total}, over your ₹${error.max_total} limit, so I left the cart as it was. To allow it, say "up to ₹${error.total}" and ask again.`
    : error.message;

function mealIdea() {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hour12: false }).format(new Date()));
  if (hour >= 5 && hour < 11) return "Idli or a dosa is popular at this time.";
  if (hour < 16 && hour >= 11) return "A thali or a biryani is popular at this time.";
  if (hour < 19 && hour >= 16) return "Chaat or a kathi roll is popular at this time.";
  return "Dal makhani or a biryani is popular at this time.";
}

type Edit = { kind: "quantity"; to?: number; by?: number; target: string } | { kind: "remove"; target: string } | { kind: "swap"; target: string; wish: Wish };

function readEdit(wish: Wish): Edit | null {
  const { text } = wish;
  const swap = /\b(?:swap|replace|change|exchange)\s+(?:the\s+|my\s+)?(.+?)\s+(?:for|with|to|into)\s+(.+)/.exec(text);
  if (swap) return { kind: "swap", target: swap[1]!, wish: parse(swap[2]!) };
  const adjust = /\bmake (?:it|that|the .+?) (less spicy|milder|mild|spicier|cheaper)\b/.exec(text);
  if (adjust) return { kind: "swap", target: "", wish: parse(adjust[1]!) };
  const remove = /\b(?:remove|delete|drop|take out|hata do|hatao)\b\s*(?:the\s+|my\s+)?(.*)/.exec(text);
  if (remove) return { kind: "remove", target: remove[1]! };
  const more = new RegExp(`\\b(?:add )?${NUMBER} more\\b\\s*(.*)|\\bek aur\\b\\s*(.*)`).exec(text);
  if (more) return { kind: "quantity", by: more[1] ? toNumber(more[1]) : 1, target: more[2] ?? more[3] ?? "" };
  const set = new RegExp(`\\b(?:make|change)\\s+(it|that|them|this|the .+?|my .+?)\\s+(?:to\\s+)?${NUMBER}\\b|\\b${NUMBER}\\s+instead\\b|\\b(?:isko|ise)?\\s*${NUMBER} kar do\\b`).exec(text);
  if (set) return { kind: "quantity", to: toNumber((set[2] ?? set[3] ?? set[4])!), target: set[1] ?? "" };
  return null;
}

async function applyEdit(tools: Toolbox, state: ConversationState, cart: CartView, edit: Edit, say: (text: string) => void) {
  if (!cart.items.length) {
    return say("Your cart is empty, so I'm not sure what to change. Which dish would you like, and how many?");
  }
  const named = edit.target.split(/[^a-z]+/).map(singular).filter((w) => DISH_WORDS.includes(w));
  if (named.length && !cart.items.some((i) => named.some((w) => i.name.toLowerCase().includes(w)))) {
    return say(`I don't see ${named.join(" ")} in your cart. It has ${cart.items.map((i) => i.name).join(", ")}.`);
  }
  const matches = named.length ? cart.items.filter((i) => named.some((w) => i.name.toLowerCase().includes(w))) : cart.items;
  if (matches.length !== 1) {
    return say(`Which one do you mean: ${(matches.length ? matches : cart.items).map((i) => i.name).join(" or ")}?`);
  }
  const item = matches[0]!;

  if (edit.kind !== "swap") {
    const quantity = edit.kind === "remove" ? 0 : Math.min(edit.to ?? item.quantity + edit.by!, 50);
    const changed = await tools.call("update_cart_item", { dish_id: item.dish_id, quantity });
    return say(!changed.ok ? explain(changed.error) : quantity ? `Changed ${item.name} to ${quantity}.` : `Removed ${item.name}.`);
  }

  const { wish } = edit;
  const lessSpicy = /less spicy|mild/.test(wish.text);
  if (lessSpicy && item.spice_level === 0) return say(`${item.name} is already not spicy at all.`);
  const found = await search(tools, {
    restaurant: cart.restaurant!.id, query: wish.dish || undefined,
    max_spice: lessSpicy ? item.spice_level - 1 : wish.maxSpice, min_spice: /spicier/.test(wish.text) ? item.spice_level + 1 : wish.minSpice,
    ...(wish.cheap ? { max_price: item.price - 1 } : {}),
  });
  const next = found?.dishes.find((d) => !cart.items.some((i) => i.dish_id === d.id));
  if (!next) return say(`${cart.restaurant!.name} has nothing like that which suits you, so I left ${item.name} in the cart.`);
  const added = await tools.call("add_to_cart", { dish_id: next.id, replace_dish_id: item.dish_id });
  if (!added.ok) return say(explain(added.error));
  say(`Swapped ${item.name} (spice ${item.spice_level}) for ${next.name} (spice ${next.spice_level}).`);
}

async function suggestUsual(tools: Toolbox, state: ConversationState, say: (text: string) => void) {
  const past = await tools.call<{ usuals: { dish_id: string; name: string; restaurant: string; available_now: boolean; price: number }[] }>("get_usual_orders");
  const usual = past.ok ? past.data.usuals.find((u) => u.available_now) : undefined;
  if (!usual) return say("You don't have a usual yet. What would you like to eat?");
  state.offer = { dish_id: usual.dish_id, name: usual.name, quantity: 1, replace: true };
  state.replaceAsked = true;
  say(`Your usual ${usual.name} from ${usual.restaurant}, ₹${usual.price}? Say yes and I'll put it in your cart.`);
}

async function search(tools: Toolbox, args: Record<string, unknown>) {
  const clean = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
  const result = await tools.call<Search>("search_restaurants", clean);
  if (!result.ok) return null;
  const dishes: Dish[] = result.data.restaurants.flatMap((r) => r.matching_dishes.map((d) => ({ ...d, restaurant: r.name, cuisine: r.cuisine })));
  return { ...result.data, dishes };
}

async function order(tools: Toolbox, state: ConversationState, user: User, cart: CartView, wish: Wish, say: (text: string) => void) {
  const limit = state.limits.maxTotal;
  const base = {
    max_price: limit ? Math.floor(limit / wish.quantity) : undefined,
    max_eta_minutes: wish.maxEta, min_spice: wish.minSpice, max_spice: wish.maxSpice,
    sort_by: wish.cheap ? "price" : wish.fast ? "eta" : undefined,
  };
  const cuisine = wish.cuisine ? normaliseCuisine(wish.cuisine) : undefined;
  // "Dinner" or "something spicy" is not a request for sweets.
  const isMeal = (d: Dish) => d.cuisine !== "Desserts";
  const adding = cart.items.length > 0 && /\b(add|also|and|aur|bhi)\b/.test(wish.text);
  const target = { ...base, query: wish.dish || undefined, cuisine, restaurant: adding ? cart.restaurant!.id : wish.restaurant };
  const found = await search(tools, target);
  if (!found) return say("I couldn't search just now. Please try again.");

  const best = found.dishes.find(isMeal) ?? found.dishes[0];
  if (best) {
    const added = await tools.call("add_to_cart", { dish_id: best.id, quantity: wish.quantity });
    if (added.ok) return say(`I picked ${wish.quantity > 1 ? `${wish.quantity} × ` : ""}${best.name} from ${best.restaurant}. It is rated ${best.rating}, with spice level ${best.spice_level} of 5.`);
    if (added.error.code !== "DIFFERENT_RESTAURANT") return say(explain(added.error));
    state.offer = { dish_id: best.id, name: best.name, quantity: wish.quantity, replace: true };
    return say(`${best.name} is from ${best.restaurant}, but your cart has food from ${cart.restaurant!.name}. Should I empty the cart and start with ${best.name}?`);
  }

  // Nothing fits. Say why, then offer the closest thing that does. The user decides, so nothing is added yet.
  const what = wish.restaurant && !adding ? wish.restaurant.replace(/\b[a-z]/g, (c) => c.toUpperCase()) : wish.dish || cuisine || "anything";
  const why = found.hidden_for_safety.dishes
    ? `I found ${what === "anything" ? "some dishes" : what}, but each match ${found.hidden_for_safety.reasons[0]}, so I left ${found.hidden_for_safety.dishes === 1 ? "it" : "them"} out.`
    : `I couldn't find ${what} ${adding ? `at ${cart.restaurant!.name}` : `in ${user.city}`} that fits.`;
  const attempts: Record<string, unknown>[] = [...wish.dish.split(" ").filter(Boolean).map((w) => ({ ...base, query: w })), base, { ...base, max_eta_minutes: undefined }, { max_price: base.max_price }];
  for (const attempt of attempts) {
    const { dishes = [] } = (await search(tools, { ...attempt, limit: 4 })) ?? {};
    const [first, ...others] = dishes.some(isMeal) && cuisine !== "Desserts" ? dishes.filter(isMeal) : dishes;
    if (!first) continue;
    const other = others.find((d) => d.restaurant !== first.restaurant);
    state.offer = { dish_id: first.id, name: first.name, quantity: wish.quantity, replace: cart.items.length > 0 };
    state.replaceAsked = cart.items.length > 0;
    return say(`${why} You could have ${first.name} from ${first.restaurant} for ₹${first.price}${other ? `, or ${other.name} from ${other.restaurant} for ₹${other.price}` : ""}. Shall I add ${wish.quantity > 1 ? `${wish.quantity} × ` : ""}${first.name}?${cart.items.length ? ` That would replace what is in your cart from ${cart.restaurant!.name}.` : ""}`);
  }
  say(`${why} Nothing else fits your limits either. You could raise the budget or allow more time.`);
}
