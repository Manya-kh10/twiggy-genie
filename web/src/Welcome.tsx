import { useState, type FormEvent } from "react";
import type { User } from "../../src/domain/types";
import { api } from "./api";
import { ProfileForm } from "./ProfileForm";
import { Logo } from "./ui";

export function Welcome({ onUser }: { onUser: (user: User) => void }) {
  const [mode, setMode] = useState<"signup" | "login">("signup");
  const [error, setError] = useState("");

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    try {
      await api("/auth/login", Object.fromEntries(new FormData(event.currentTarget)));
      onUser((await api<{ user: User }>("/me")).user);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <main className="welcome">
      <section className="pitch">
        <Logo />
        <h1>Tell Genie what you feel like eating.</h1>
        <p>It finds a dish that suits your diet, allergies and budget, and it orders only after you say yes.</p>
        <blockquote>“Something spicy under ₹300 in 30 minutes, no peanuts”</blockquote>
      </section>
      <section className="card">
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={mode === "signup"} onClick={() => setMode("signup")}>Create account</button>
          <button role="tab" aria-selected={mode === "login"} onClick={() => setMode("login")}>Log in</button>
        </div>
        {mode === "signup" ? <ProfileForm onDone={onUser} /> : (
          <form className="form" onSubmit={login}>
            <label>Email<input name="email" type="email" required autoComplete="email" /></label>
            <label>Password<input name="password" type="password" required autoComplete="current-password" /></label>
            {error && <p className="error" role="alert">{error}</p>}
            <button className="primary">Log in</button>
          </form>
        )}
      </section>
    </main>
  );
}
