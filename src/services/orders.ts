import { createHash, randomBytes, randomInt } from "node:crypto";
import { config } from "../config.js";
import type { Db, Queryable } from "../db/client.js";
import { DomainError, notFound } from "../domain/errors.js";
import { violations } from "../domain/guardrails.js";
import { ORDER_FLOW, type Dish, type OrderStatus, type User } from "../domain/types.js";
import { assertOrderable, assertServable, assertWithinLimit, loadCart, presentCart, resetCart, type LoadedCart } from "./cart.js";
import { DISH_COLUMNS } from "./catalog.js";
import { publish } from "./events.js";

interface Confirmation { id: string; cart_fingerprint: string; total: number; step: number; expired: boolean; used_at: Date | null; order_id: string | null }

/** Everything the user agreed to. If any of it changes after the preview, the confirmation no longer matches. */
function fingerprint(cart: LoadedCart, user: User) {
  const agreed = {
    restaurant: cart.restaurant?.id, address: user.address, city: user.city, who: cart.who, maxTotal: cart.maxTotal,
    items: cart.items.map((i) => [i.id, i.quantity, i.price, i.added_by]),
  };
  return createHash("sha256").update(JSON.stringify(agreed)).digest("hex");
}

/** Every rule, checked again. Runs for the preview and once more inside the transaction that places the order. */
function assertCartCanBeOrdered(cart: LoadedCart, user: User) {
  if (!cart.restaurant || !cart.items.length) throw new DomainError("EMPTY_CART", "The cart is empty. Add a dish first.");
  assertOrderable(cart.restaurant, user);
  for (const item of cart.items) assertServable(item, cart.who);
  assertWithinLimit(cart);
}

async function issueConfirmation(q: Queryable, user: User, cart: LoadedCart, step: 1 | 2) {
  // One live confirmation per user: a new preview replaces the last one.
  await q.query("DELETE FROM confirmations WHERE user_id = $1 AND used_at IS NULL", [user.id]);
  const id = `cnf_${randomBytes(18).toString("base64url")}`;
  const [row] = await q.query<{ expires_at: Date }>(
    `INSERT INTO confirmations (id, user_id, cart_fingerprint, total, step, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6)) RETURNING expires_at`,
    [id, user.id, fingerprint(cart, user), cart.total, step, config.confirmationTtlSeconds],
  );
  return { confirmation_id: id, expires_at: new Date(row!.expires_at).toISOString() };
}

export async function previewOrder(db: Db, user: User) {
  return db.tx(async (q) => {
    const cart = await loadCart(q, user);
    assertCartCanBeOrdered(cart, user);
    const highValue = cart.total > config.highValueLimit;
    return {
      ...(await issueConfirmation(q, user, cart, 1)),
      ...presentCart(cart, user),
      delivery_address: user.address,
      needs_second_confirmation: highValue,
      next_step: highValue
        ? `Show this to the user and wait for a yes. The total is over ₹${config.highValueLimit}, so place_order will then ask for a second yes.`
        : "Show this to the user and wait for a yes. Only then call place_order with the confirmation_id.",
    };
  });
}

export async function placeOrder(db: Db, user: User, confirmationId: string) {
  const outcome = await db.tx(async (q) => {
    // Locking the cart first means that two calls with one confirmation can't both pass the checks below.
    const cart = await loadCart(q, user);
    const [confirmation] = await q.query<Confirmation>("SELECT *, expires_at <= now() AS expired FROM confirmations WHERE id = $1 AND user_id = $2 FOR UPDATE", [confirmationId, user.id]);
    if (!confirmation) throw new DomainError("CONFIRMATION_INVALID", "This confirmation id is not valid. Call preview_order, show the user the preview, and wait for a yes.");
    if (confirmation.used_at) throw new DomainError("CONFIRMATION_USED", `This confirmation was already used for order ${confirmation.order_id}. Nothing new was ordered.`, { order_id: confirmation.order_id });
    if (confirmation.expired) throw new DomainError("CONFIRMATION_EXPIRED", "This confirmation has expired. Call preview_order again and ask the user again.");
    if (confirmation.cart_fingerprint !== fingerprint(cart, user)) {
      throw new DomainError("CART_CHANGED", "The cart, address or profile changed after the preview. Call preview_order again and ask the user again.");
    }
    assertCartCanBeOrdered(cart, user);

    if (cart.total > config.highValueLimit && confirmation.step === 1) {
      // Returned, not thrown: the new confirmation must be saved, and a throw would roll it back.
      return { needsSecond: await issueConfirmation(q, user, cart, 2), total: cart.total };
    }

    const view = presentCart(cart, user);
    const id = `TWG-${randomBytes(5).toString("hex").toUpperCase()}`;
    await q.query(
      `INSERT INTO orders (id, user_id, restaurant_id, status, total, address, eta_minutes, next_transition_at)
       VALUES ($1, $2, $3, 'PLACED', $4, $5, $6, now() + make_interval(secs => $7))`,
      [id, user.id, cart.restaurant!.id, cart.total, user.address, view.eta_minutes, stageSeconds()],
    );
    for (const i of cart.items) {
      await q.query("INSERT INTO order_items (order_id, dish_id, name, price, quantity, added_by) VALUES ($1, $2, $3, $4, $5, $6)", [id, i.id, i.name, i.price, i.quantity, i.added_by]);
    }
    await q.query("INSERT INTO order_events (order_id, status) VALUES ($1, 'PLACED')", [id]);
    await q.query("UPDATE confirmations SET used_at = now(), order_id = $2 WHERE id = $1", [confirmationId, id]);
    await resetCart(q, user.id);
    return { orderId: id };
  });

  if (outcome.needsSecond) {
    throw new DomainError(
      "SECOND_CONFIRMATION_REQUIRED",
      `Nothing was ordered. The total is ₹${outcome.total}, over ₹${config.highValueLimit}. Ask the user to confirm this amount again, then call place_order with the new confirmation_id.`,
      { total: outcome.total, ...outcome.needsSecond },
    );
  }
  publish(user.id, { type: "cart_changed", by: "you" });
  return trackOrder(db, user, outcome.orderId);
}

interface OrderRow { id: string; restaurant_id: string; restaurant: string; status: OrderStatus; total: number; address: string; eta_minutes: number; placed_at: Date }

export async function trackOrder(db: Db, user: User, orderId?: string) {
  await advanceDueOrders(db);
  const [order] = await db.query<OrderRow>(
    `SELECT o.id, o.restaurant_id, r.name AS restaurant, o.status, o.total, o.address, o.eta_minutes, o.placed_at
     FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.user_id = $1 AND ($2::text IS NULL OR o.id = $2) ORDER BY o.placed_at DESC LIMIT 1`,
    [user.id, orderId?.trim().toUpperCase() ?? null],
  );
  if (!order) throw notFound(orderId ? `Order ${orderId.slice(0, 30)}` : "An order");
  const items = await db.query<{ dish_id: string; name: string; price: number; quantity: number }>("SELECT dish_id, name, price, quantity FROM order_items WHERE order_id = $1", [order.id]);
  const events = await db.query<{ status: string; at: Date }>("SELECT status, at FROM order_events WHERE order_id = $1 ORDER BY at", [order.id]);
  return {
    order_id: order.id, status: order.status, restaurant: { id: order.restaurant_id, name: order.restaurant }, items, total: order.total,
    delivery_address: order.address, eta_minutes: order.eta_minutes, placed_at: new Date(order.placed_at).toISOString(),
    can_cancel: CANCELLABLE.includes(order.status),
    timeline: events.map((e) => ({ status: e.status, at: new Date(e.at).toISOString() })),
  };
}
export type OrderView = Awaited<ReturnType<typeof trackOrder>>;

const CANCELLABLE: OrderStatus[] = ["PLACED", "ACCEPTED"];

export async function cancelOrder(db: Db, user: User, orderId: string) {
  const id = orderId.trim().toUpperCase();
  const current = await trackOrder(db, user, id);
  // The status is checked in the UPDATE itself, so the simulator can't move the order on in between.
  const changed = await db.query("UPDATE orders SET status = 'CANCELLED', next_transition_at = NULL WHERE id = $1 AND user_id = $2 AND status = ANY($3::text[]) RETURNING id", [id, user.id, CANCELLABLE]);
  if (!changed.length) {
    const why = current.status === "CANCELLED" ? "is already cancelled" : "can't be cancelled, because the restaurant has started on it";
    throw new DomainError("CANNOT_CANCEL", `Order ${id} ${why}.`, { order_id: id });
  }
  await db.query("INSERT INTO order_events (order_id, status) VALUES ($1, 'CANCELLED')", [id]);
  publish(user.id, { type: "order_status", order_id: id, status: "CANCELLED", restaurant: current.restaurant.name });
  return trackOrder(db, user, id);
}

const stageSeconds = () => Math.max(1, Math.round(config.simStageSeconds * (randomInt(70, 131) / 100)));

/** Moves each order whose time has come to its next stage. Safe to call from several places at once. */
export async function advanceDueOrders(db: Db) {
  const due = await db.query<{ id: string; status: OrderStatus }>("SELECT id, status FROM orders WHERE next_transition_at <= now() LIMIT 200");
  for (const { id, status } of due) {
    const next = ORDER_FLOW[ORDER_FLOW.indexOf(status as (typeof ORDER_FLOW)[number]) + 1]!;
    const [moved] = await db.query<{ user_id: string; restaurant: string }>(
      `UPDATE orders o SET status = $3, next_transition_at = CASE WHEN $3 = 'DELIVERED' THEN NULL ELSE now() + make_interval(secs => $4) END
       FROM restaurants r WHERE r.id = o.restaurant_id AND o.id = $1 AND o.status = $2 RETURNING o.user_id, r.name AS restaurant`,
      [id, status, next, stageSeconds()],
    );
    if (!moved) continue;
    await db.query("INSERT INTO order_events (order_id, status) VALUES ($1, $2) ON CONFLICT DO NOTHING", [id, next]);
    publish(moved.user_id, { type: "order_status", order_id: id, status: next, restaurant: moved.restaurant });
  }
}

export function startSimulator(db: Db) {
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    await advanceDueOrders(db).catch((error) => console.error("simulator:", error));
    busy = false;
  }, 1000);
  return () => clearInterval(timer);
}

export async function listOrders(db: Db, user: User) {
  return db.query<{ order_id: string; status: string; restaurant: string; total: number; placed_at: Date }>(
    `SELECT o.id AS order_id, o.status, r.name AS restaurant, o.total, o.placed_at FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.user_id = $1 ORDER BY o.placed_at DESC LIMIT 20`,
    [user.id],
  );
}

/** Preference memory: what this user orders most. A dish that their current profile rules out is not suggested. */
export async function usualOrders(db: Db, user: User) {
  const rows = await db.query<Dish & { restaurant: string; is_open: boolean; city: string; times: number }>(
    `SELECT ${DISH_COLUMNS.split(", ").map((c) => `d.${c}`).join(", ")}, r.name AS restaurant, r.is_open, r.city, count(DISTINCT o.id)::int AS times
     FROM orders o JOIN order_items i ON i.order_id = o.id JOIN dishes d ON d.id = i.dish_id JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.user_id = $1 AND o.status <> 'CANCELLED'
     GROUP BY d.id, r.id ORDER BY times DESC, max(o.placed_at) DESC LIMIT 10`,
    [user.id],
  );
  return {
    usuals: rows.filter((d) => !violations(d, user).length).slice(0, 5).map((d) => ({
      dish_id: d.id, name: d.name, restaurant: d.restaurant, restaurant_id: d.restaurant_id, price: d.price, times: d.times,
      available_now: d.is_open && d.city === user.city,
    })),
  };
}
