import { useEffect, useState, type FormEvent } from "react";
import type { User } from "../../src/domain/types";
import { api } from "./api";

const DIETS = [["veg", "Vegetarian"], ["eggetarian", "Veg and egg"], ["nonveg", "Everything"], ["jain", "Jain"]] as const;
const ALLERGENS = [["dairy", "Dairy"], ["gluten", "Gluten"], ["soy", "Soy"], ["peanut", "Peanuts"], ["tree_nut", "Tree nuts"], ["egg", "Egg"], ["shellfish", "Shellfish"], ["fish", "Fish"]] as const;

/** Signs up when there is no user, and edits the profile when there is one. */
export function ProfileForm({ user, onDone }: { user?: User; onDone: (user: User) => void }) {
  const [places, setPlaces] = useState<Record<string, string[]>>({});
  const [city, setCity] = useState(user?.city ?? "Bengaluru");
  const [allergens, setAllergens] = useState<string[]>(user?.allergens ?? []);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => void api<Record<string, string[]>>("/places").then(setPlaces, () => {}), []);
  const other = allergens.filter((a) => !ALLERGENS.some(([key]) => key === a));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    setBusy(true);
    setError("");
    try {
      const profile = { name: form.name, city, address: form.address, diet: form.diet, allergens, budget: form.budget ? Number(form.budget) : null };
      const saved = user ? await api<{ user: User }>("/me", profile, "PATCH") : await api<{ user: User }>("/auth/signup", { ...profile, email: form.email, password: form.password });
      onDone(saved.user);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <form className="form" onSubmit={submit}>
      <label>Name<input name="name" required maxLength={60} defaultValue={user?.name} autoComplete="name" /></label>
      {!user && (
        <div className="pair">
          <label>Email<input name="email" type="email" required autoComplete="email" /></label>
          <label>Password<input name="password" type="password" required minLength={8} autoComplete="new-password" placeholder="8 characters or more" /></label>
        </div>
      )}
      <div className="pair">
        <label>City<select value={city} onChange={(e) => setCity(e.target.value)}>{(Object.keys(places).length ? Object.keys(places) : [city]).map((c) => <option key={c}>{c}</option>)}</select></label>
        <label>Budget per order (₹)<input name="budget" type="number" min={1} max={100000} defaultValue={user?.budget ?? ""} placeholder="Optional" /></label>
      </div>
      <label>Address<input name="address" required minLength={3} maxLength={200} defaultValue={user?.address} list="areas" placeholder={places[city] ? `12, ${places[city]![0]}` : ""} autoComplete="street-address" /></label>
      <datalist id="areas">{places[city]?.map((a) => <option key={a} value={a} />)}</datalist>
      <fieldset><legend>I eat</legend><div className="chips">
        {DIETS.map(([key, label]) => <label className="chip" key={key}><input type="radio" name="diet" value={key} required defaultChecked={(user?.diet ?? "veg") === key} /><span>{label}</span></label>)}
      </div></fieldset>
      <fieldset><legend>I'm allergic to</legend><div className="chips">
        {[...ALLERGENS, ...other.map((a) => [a, a] as const)].map(([key, label]) => (
          <label className="chip" key={key}><input type="checkbox" checked={allergens.includes(key)} onChange={() => setAllergens((now) => (now.includes(key) ? now.filter((a) => a !== key) : [...now, key]))} /><span>{label}</span></label>
        ))}
      </div></fieldset>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" disabled={busy}>{user ? "Save profile" : "Create account"}</button>
    </form>
  );
}
