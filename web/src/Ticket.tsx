import { useState } from "react";
import type { CartView } from "../../src/services/cart";
import type { OrderView } from "../../src/services/orders";
import { api } from "./api";
import { STATUS_TEXT, VegMark } from "./ui";

export interface CartState { cart: CartView; contributors: { dish_id: string; added_by: string; quantity: number }[] }

/** The live cart, drawn as the paper ticket that a restaurant kitchen works from. */
export function Ticket({ state, order, onChanged, onCheckout, busy }: { state: CartState | null; order: OrderView | null; onChanged: () => void; onCheckout: () => void; busy: boolean }) {
  const [message, setMessage] = useState("");
  const cart = state?.cart;

  async function setQuantity(dishId: string, quantity: number) {
    setMessage("");
    await api(`/cart/items/${dishId}`, { quantity }, "PATCH").catch((e: Error) => setMessage(e.message));
    onChanged();
  }
  async function share() {
    setMessage("");
    try {
      const { code } = await api<{ code: string }>("/group", {});
      const link = `${location.origin}/g/${code}`;
      const copied = await navigator.clipboard?.writeText(link).then(() => true, () => false);
      setMessage(`${copied ? "Link copied" : "Share this link"}: ${link}`);
    } catch (e) {
      setMessage((e as Error).message);
    }
  }

  return (
    <div className="side">
      <section className="ticket" aria-label="Your cart">
        <h2>{cart?.restaurant?.name ?? "Your cart"}</h2>
        {!cart?.items.length ? <p className="muted">Nothing here yet. Ask Genie for a dish, and it will show up on this ticket.</p> : (
          <>
            <ul>
              {cart.items.map((item, i) => {
                const by = state!.contributors.filter((c) => c.dish_id === item.dish_id).map((c) => c.added_by);
                return (
                  <li key={`${item.dish_id}-${i}`}>
                    <VegMark type={item.veg_type} />
                    <span className="dish">{item.name}{by.length > 0 && <small>added by {by.join(", ")}</small>}</span>
                    <span className="stepper">
                      <button aria-label={`One less ${item.name}`} onClick={() => setQuantity(item.dish_id, item.quantity - 1)}>−</button>
                      <output>{item.quantity}</output>
                      <button aria-label={`One more ${item.name}`} onClick={() => setQuantity(item.dish_id, item.quantity + 1)}>+</button>
                    </span>
                    <span className="amount">₹{item.line_total}</span>
                  </li>
                );
              })}
            </ul>
            <dl>
              <div><dt>Delivery</dt><dd>about {cart.eta_minutes} min</dd></div>
              {cart.limits.max_total && <div><dt>Your limit</dt><dd>₹{cart.limits.max_total}</dd></div>}
              {cart.limits.avoided_allergens.length > 0 && <div><dt>Kept out</dt><dd>{cart.limits.avoided_allergens.join(", ").replace(/_/g, " ")}</dd></div>}
              <div className="total"><dt>Total</dt><dd>₹{cart.total}</dd></div>
            </dl>
            <button className="primary" onClick={onCheckout} disabled={busy}>Review order</button>
            <button className="quiet" onClick={share}>Let friends add dishes</button>
          </>
        )}
        {message && <p className="note" role="status">{message}</p>}
      </section>
      {order && <Tracker order={order} />}
    </div>
  );
}

const STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];

function Tracker({ order }: { order: OrderView }) {
  const at = STEPS.indexOf(order.status);
  return (
    <section className="tracker" aria-label="Your order" aria-live="polite">
      <h2>{STATUS_TEXT[order.status]}</h2>
      <p className="muted">{order.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")} from {order.restaurant.name}</p>
      {at >= 0 && <div className="track" role="progressbar" aria-valuemin={0} aria-valuemax={4} aria-valuenow={at} aria-label="Order progress">{STEPS.map((s, i) => <i key={s} className={i <= at ? "on" : ""} />)}</div>}
      <p className="muted small">{order.order_id}, ₹{order.total}</p>
    </section>
  );
}
