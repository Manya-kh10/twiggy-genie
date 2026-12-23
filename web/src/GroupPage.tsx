import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { Logo, VegMark } from "./ui";

interface Dish { id: string; name: string; price: number; veg_type: string; spice_level: number; allergens: string[]; rating: number }
interface Group { host: string; restaurant: { name: string } | null; dishes: Dish[]; items: { name: string; quantity: number; line_total: number }[]; total: number }

/** What a friend sees behind a shared link. */
export function GroupPage({ code }: { code: string }) {
  const [group, setGroup] = useState<Group | null>(null);
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const load = useCallback(() => void api<Group>(`/group/${code}`).then(setGroup, (e: Error) => setMessage(e.message)), [code]);
  useEffect(() => {
    load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [load]);

  async function add(dish: Dish) {
    if (!name.trim()) return setMessage("Enter your name first, so your friend knows who added it.");
    try {
      setGroup(await api<Group>(`/group/${code}/items`, { name, dish_id: dish.id }));
      setMessage(`Added ${dish.name}.`);
    } catch (e) {
      setMessage((e as Error).message);
    }
  }

  return (
    <main className="group">
      <Logo />
      {!group ? <p>{message || "Loading the menu…"}</p> : !group.restaurant ? <h1>{group.host} has already ordered, or emptied the cart.</h1> : (
        <>
          <h1>Add to {group.host}'s order from {group.restaurant.name}</h1>
          <p className="muted">Only dishes that fit {group.host}'s diet and allergies are listed. {group.host} confirms and pays.</p>
          <label className="guest">Your name<input value={name} onChange={(e) => setName(e.target.value)} maxLength={24} autoComplete="given-name" /></label>
          <p className="note" role="status">{message || (group.items.length ? `In the cart: ${group.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")}. Total ₹${group.total}.` : "")}</p>
          <ul className="menu">
            {group.dishes.map((d) => (
              <li key={d.id}>
                <VegMark type={d.veg_type} />
                <span className="dish">{d.name}<small>Spice {d.spice_level} of 5, rated {d.rating}{d.allergens.length > 0 && `, contains ${d.allergens.join(", ").replace(/_/g, " ")}`}</small></span>
                <span className="amount">₹{d.price}</span>
                <button className="add" onClick={() => add(d)} aria-label={`Add ${d.name}`}>Add</button>
              </li>
            ))}
          </ul>
        </>
      )}
    </main>
  );
}
