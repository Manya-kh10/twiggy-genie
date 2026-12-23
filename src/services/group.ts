import { randomBytes } from "node:crypto";
import type { Db } from "../db/client.js";
import { DomainError, notFound } from "../domain/errors.js";
import type { User } from "../domain/types.js";
import { addToCart, viewCart } from "./cart.js";
import { getMenu } from "./catalog.js";

/** A link that lets friends add dishes to the host's cart. They can't see the address, preview or order. */
export async function createGroupLink(db: Db, user: User) {
  const cart = await viewCart(db, user);
  if (!cart.restaurant) throw new DomainError("EMPTY_CART", "Add one dish first, so that friends know which restaurant it is.");
  const code = randomBytes(9).toString("base64url");
  await db.query("DELETE FROM group_links WHERE user_id = $1", [user.id]);
  await db.query("INSERT INTO group_links (code, user_id, expires_at) VALUES ($1, $2, now() + interval '3 hours')", [code, user.id]);
  return { code };
}

async function hostOf(db: Db, code: string) {
  const [host] = await db.query<User>("SELECT u.* FROM group_links g JOIN users u ON u.id = g.user_id WHERE g.code = $1 AND g.expires_at > now()", [code]);
  if (!host) throw notFound("This group order");
  return host;
}

export async function viewGroup(db: Db, code: string) {
  const host = await hostOf(db, code);
  const cart = await viewCart(db, host);
  if (!cart.restaurant) return { host: host.name, restaurant: null, dishes: [], items: [], total: 0 };
  const menu = await getMenu(db, host, cart.restaurant.id, true);
  return { host: host.name, restaurant: cart.restaurant, dishes: menu.dishes, items: cart.items, total: cart.total };
}

/** The host's allergens, diet and limit apply to every dish, because the food arrives and is shared together. */
export async function addToGroup(db: Db, code: string, guest: string, dishId: string, quantity: number) {
  const host = await hostOf(db, code);
  if (!(await viewCart(db, host)).restaurant) throw new DomainError("GROUP_CLOSED", "The host has already ordered or emptied the cart.");
  await addToCart(db, host, { dish_id: dishId, quantity }, guest);
  return viewGroup(db, code);
}
