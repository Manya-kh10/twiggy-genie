import { afterAll, beforeAll, expect, it } from "vitest";
import { advanceDueOrders } from "../src/services/orders.js";
import { boot, evalToken, mcp, type Server } from "./helpers.js";

let server: Server;
beforeAll(async () => void (server = await boot()));
afterAll(() => server.stop());

async function api(path: string, body?: unknown, cookie = "", method = body ? "POST" : "GET") {
  const response = await fetch(server.url + path, { method, headers: { "Content-Type": "application/json", Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, body: (await response.json()) as any, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "", setCookie: response.headers.get("set-cookie") ?? "" };
}
const account = { email: "Asha@example.com", password: "long enough", name: "Asha", city: "bangalore", address: "12, Indiranagar", diet: "vegetarian", allergens: ["Peanuts"], budget: 400 };

it("signs up, logs in, edits the profile and logs out", async () => {
  const made = await api("/api/auth/signup", account);
  expect(made.body.user).toMatchObject({ city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: 400, lat: 12.9784 });
  expect(JSON.stringify(made.body)).not.toContain("password");
  expect(made.setCookie).toMatch(/HttpOnly/);
  expect((await api("/api/auth/signup", account)).status).toBe(409);
  expect((await api("/api/auth/login", { email: account.email, password: "wrong password" })).status).toBe(401);
  expect((await api("/api/auth/login", { email: "nobody@example.com", password: "wrong password" })).status).toBe(401);
  const { cookie } = await api("/api/auth/login", { email: "asha@example.com", password: account.password });
  expect((await api("/api/me", { diet: "jain" }, cookie, "PATCH")).body.user.diet).toBe("jain");
  await api("/api/auth/logout", {}, cookie);
  expect((await api("/api/me", undefined, cookie)).status).toBe(401);
});

it("stores no usable secret", async () => {
  const token = await evalToken(server, { diet: "veg", city: "Pune" });
  expect(JSON.stringify(await server.db.query("SELECT * FROM tokens"))).not.toContain(token);
  expect(JSON.stringify(await server.db.query("SELECT password_hash FROM users"))).not.toContain(account.password);
});

it("rejects bad input", async () => {
  for (const bad of [{ ...account, email: "x" }, { ...account, email: "b@example.com", diet: "carnivore" }, { ...account, email: "b@example.com", city: "Paris" }]) {
    expect((await api("/api/auth/signup", bad)).status).toBe(400);
  }
  expect((await api("/api/cart")).status).toBe(401);
  expect((await api("/api/nothing")).status).toBe(404);
});

it("moves an order through each stage, and stops cancelling once it is being prepared", async () => {
  const t = await mcp(server, await evalToken(server, { diet: "nonveg", city: "Bengaluru" }));
  await t.ok("add_to_cart", { dish_id: "D0001" });
  const { order_id } = await t.ok("place_order", await t.ok("preview_order"));
  const seen: string[] = [];
  for (let i = 0; i < 4; i++) {
    await server.db.query("UPDATE orders SET next_transition_at = now() - interval '1 second' WHERE id = $1", [order_id]);
    await advanceDueOrders(server.db);
    seen.push((await t.ok("track_order", { order_id })).status);
    if (seen.at(-1) === "PREPARING") expect((await t.fails("cancel_order", { order_id })).code).toBe("CANNOT_CANCEL");
  }
  expect(seen).toEqual(["ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
  expect((await t.ok("track_order")).timeline).toHaveLength(5);
});

it("lets friends add to a group order under the host's rules", async () => {
  const { cookie } = await api("/api/auth/signup", { ...account, email: "host@example.com", allergens: ["gluten"], budget: null });
  expect((await api("/api/group", {}, cookie)).body.error.code).toBe("EMPTY_CART");
  await api("/api/cart/items", { dish_id: "D0001" }, cookie);
  const { code } = (await api("/api/group", {}, cookie)).body;
  const view = (await api(`/api/group/${code}`)).body;
  expect(JSON.stringify(view)).not.toContain("Indiranagar");
  expect((await api(`/api/group/${code}/items`, { name: "Ravi", dish_id: "D0003" })).body.error.code).toBe("ALLERGEN_BLOCKED");
  expect((await api(`/api/group/${code}/items`, { name: "Ravi", dish_id: "D0005" })).body.items).toHaveLength(2);
  expect((await api("/api/cart", undefined, cookie)).body.contributors).toEqual([{ dish_id: "D0005", added_by: "Ravi", quantity: 1 }]);
  expect((await api("/api/group/wrong")).status).toBe(404);
});
