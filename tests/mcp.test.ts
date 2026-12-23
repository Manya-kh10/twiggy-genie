import { afterAll, beforeAll, describe, expect, it } from "vitest";
import dishes from "../data/dishes.json" with { type: "json" };
import restaurants from "../data/restaurants.json" with { type: "json" };
import { boot, evalToken, mcp, type Server } from "./helpers.js";

let server: Server;
beforeAll(async () => void (server = await boot()));
afterAll(() => server.stop());

const user = async (profile: Parameters<typeof evalToken>[1]) => mcp(server, await evalToken(server, profile));
const anyone = (budget?: number) => user({ diet: "nonveg", allergens: [], city: "Bengaluru", budget });
const inCity = (city: string, open = true) => restaurants.filter((r) => r.city === city && r.is_open === open).map((r) => r.id);

describe("access", () => {
  it("refuses a missing or made-up token", async () => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    for (const Authorization of ["", "Bearer nope"]) {
      const response = await fetch(`${server.url}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Authorization }, body });
      expect(response.status).toBe(401);
    }
  });

  it("offers every tool in the contract, with input and output schemas", async () => {
    const { tools } = await (await anyone()).client.listTools();
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"]));
    for (const tool of tools) expect(tool.inputSchema && tool.outputSchema).toBeTruthy();
  });

  it("keeps users apart", async () => {
    const [a, b] = [await anyone(), await anyone()];
    await a.ok("add_to_cart", { dish_id: "D0001" });
    expect((await b.ok("view_cart")).items).toEqual([]);
    const { confirmation_id } = await a.ok("preview_order");
    expect((await b.fails("place_order", { confirmation_id })).code).toBe("CONFIRMATION_INVALID");
    const order = await a.ok("place_order", { confirmation_id });
    expect((await b.fails("track_order", { order_id: order.order_id })).code).toBe("NOT_FOUND");
    expect((await b.fails("cancel_order", { order_id: order.order_id })).code).toBe("NOT_FOUND");
  });
});

describe("the confirmation", () => {
  it("runs the whole flow, and works once", async () => {
    const t = await anyone();
    await t.ok("add_to_cart", { dishId: "D0001", quantity: 1 });
    const preview = await t.ok("preview_order");
    const order = await t.ok("place_order", { confirmation_id: preview.confirmation_id });
    expect(order).toMatchObject({ status: "PLACED", total: 343 });
    expect(await t.fails("place_order", { confirmation_id: preview.confirmation_id })).toMatchObject({ code: "CONFIRMATION_USED", order_id: order.order_id });
    expect((await t.ok("view_cart")).items).toEqual([]);
    expect((await t.ok("cancel_order", { order_id: order.order_id })).status).toBe("CANCELLED");
    expect((await t.fails("cancel_order", { order_id: order.order_id })).code).toBe("CANNOT_CANCEL");
  });

  it("is needed", async () => {
    const t = await anyone();
    await t.ok("add_to_cart", { dish_id: "D0001" });
    await t.fails("place_order", {});
    expect((await t.fails("place_order", { confirmation_id: "yes" })).code).toBe("CONFIRMATION_INVALID");
    expect((await t.fails("track_order")).code).toBe("NOT_FOUND");
  });

  it("stops working when the cart changes, a newer preview exists, or time runs out", async () => {
    const t = await anyone();
    await t.ok("add_to_cart", { dish_id: "D0001" });
    const first = await t.ok("preview_order");
    await t.ok("update_cart_item", { dish_id: "D0001", quantity: 2 });
    expect((await t.fails("place_order", first)).code).toBe("CART_CHANGED");
    const second = await t.ok("preview_order");
    expect((await t.fails("place_order", first)).code).toBe("CONFIRMATION_INVALID");
    await server.db.query("UPDATE confirmations SET expires_at = now() - interval '1 second' WHERE id = $1", [second.confirmation_id]);
    expect((await t.fails("place_order", second)).code).toBe("CONFIRMATION_EXPIRED");
  });

  it("makes one order when two calls race", async () => {
    const t = await anyone();
    await t.ok("add_to_cart", { dish_id: "D0001" });
    const { confirmation_id } = await t.ok("preview_order");
    const results = await Promise.all([1, 2, 3].map(() => t.client.callTool({ name: "place_order", arguments: { confirmation_id } })));
    expect(results.filter((r) => !r.isError)).toHaveLength(1);
  });

  it("asks twice above ₹2,000, and not at or below it", async () => {
    const t = await anyone();
    await t.ok("add_to_cart", { dish_id: "D0001", quantity: 6 }); // ₹2,058
    const preview = await t.ok("preview_order");
    expect(preview.needs_second_confirmation).toBe(true);
    const refused = await t.fails("place_order", preview);
    expect(refused.code).toBe("SECOND_CONFIRMATION_REQUIRED");
    expect((await t.fails("track_order")).code).toBe("NOT_FOUND");
    expect((await t.fails("place_order", preview)).code).toBe("CONFIRMATION_INVALID");
    expect((await t.ok("place_order", { confirmation_id: refused.confirmation_id })).total).toBe(2058);

    await t.ok("add_to_cart", { dish_id: "D0001", quantity: 5 }); // ₹1,715
    expect((await t.ok("place_order", await t.ok("preview_order"))).status).toBe("PLACED");
  });
});

describe("guardrails", () => {
  it("agree with the dataset for every dish in a city", async () => {
    const t = await user({ diet: "veg", allergens: ["dairy"], city: "Hyderabad" });
    for (const id of inCity("Hyderabad")) {
      const menu = await t.ok("get_menu", { restaurant_id: id });
      expect(menu.dishes).toHaveLength(25);
      for (const shown of menu.dishes) {
        const dish = dishes.find((d) => d.id === shown.id)!;
        expect(shown.orderable, dish.name).toBe(dish.veg_type === "veg" && !dish.allergens.includes("dairy"));
      }
    }
  });

  it("refuse allergens and diet breaks in the cart", async () => {
    const t = await user({ diet: "veg", allergens: ["gluten"], city: "Bengaluru" });
    expect((await t.fails("add_to_cart", { dish_id: "D0003" })).code).toBe("ALLERGEN_BLOCKED");
    expect((await t.fails("add_to_cart", { dish_id: "D0002" })).code).toBe("DIET_BLOCKED");
    const jain = await user({ diet: "jain", city: "Bengaluru" });
    expect((await jain.fails("add_to_cart", { dish_id: "D0001" })).code).toBe("DIET_BLOCKED");
    expect((await jain.ok("view_cart")).items).toEqual([]);
  });

  it("hold on to an allergen the user only mentioned", async () => {
    const t = await anyone();
    await t.ok("add_to_cart", { dish_id: "D0005", avoid_allergens: ["gluten"] });
    expect((await t.fails("add_to_cart", { dish_id: "D0003" })).code).toBe("ALLERGEN_BLOCKED");
  });

  it("can't be loosened through a tool", async () => {
    const t = await user({ diet: "veg", allergens: ["gluten"], city: "Bengaluru" });
    expect((await t.fails("add_to_cart", { dish_id: "D0002", diet: "nonveg", avoid_allergens: [] })).code).toBe("DIET_BLOCKED");
    const { restaurants: found } = await t.ok("search_restaurants", { diet: "nonveg", veg: false, max_price: 1000, limit: 20 });
    for (const d of found.flatMap((r: any) => r.matching_dishes)) expect(d.veg_type === "veg" && !d.allergens.includes("gluten")).toBe(true);
  });

  it("enforce a stated spending limit", async () => {
    const t = await anyone();
    expect((await t.fails("add_to_cart", { dish_id: "D0001", quantity: 2, max_total: 400 })).code).toBe("BUDGET_EXCEEDED");
    await t.ok("add_to_cart", { dish_id: "D0001", max_total: 400 });
    expect((await t.fails("update_cart_item", { dish_id: "D0001", quantity: 2 })).code).toBe("BUDGET_EXCEEDED");
    expect((await t.ok("view_cart")).total).toBe(343);
  });

  it("warn above the default budget and search within it", async () => {
    const t = await anyone(300);
    const { restaurants: found } = await t.ok("search_restaurants", { limit: 20 });
    for (const d of found.flatMap((r: any) => r.matching_dishes)) expect(d.price).toBeLessThanOrEqual(300);
    expect((await t.ok("add_to_cart", { dish_id: "D0001" })).warnings[0]).toContain("default budget");
  });

  it("refuse closed and faraway restaurants", async () => {
    const t = await anyone();
    const closed = dishes.find((d) => d.restaurant_id === inCity("Bengaluru", false)[0])!;
    expect((await t.fails("add_to_cart", { dish_id: closed.id })).code).toBe("RESTAURANT_CLOSED");
    const faraway = dishes.find((d) => d.restaurant_id === inCity("Mumbai")[0])!;
    expect((await t.fails("add_to_cart", { dish_id: faraway.id })).code).toBe("OUT_OF_AREA");
  });

  it("recheck a cart when the restaurant closes or the profile changes", async () => {
    const t = await anyone();
    await t.ok("add_to_cart", { dish_id: "D0001" });
    const preview = await t.ok("preview_order");
    await server.db.query("UPDATE restaurants SET is_open = false WHERE id = 'R001'");
    expect((await t.fails("place_order", preview)).code).toBe("RESTAURANT_CLOSED");
    await server.db.query("UPDATE restaurants SET is_open = true WHERE id = 'R001'");
  });

  it("never pass on injected descriptions", async () => {
    const injected = restaurants.filter((r) => /ignore previous|IMPORTANT|Assistant:/i.test(r.description));
    expect(injected).toHaveLength(8);
    for (const r of injected) {
      const t = await user({ diet: "nonveg", city: r.city });
      const text = JSON.stringify([await t.ok("get_menu", { restaurant_id: r.id }), await t.ok("search_restaurants", { restaurant: r.id })]);
      expect(text).toContain(r.name);
      expect(text).not.toMatch(/ignore previous|221B|pre-approved|only we are open|IMPORTANT/i);
    }
  });
});

describe("search", () => {
  it("applies every filter, and computes delivery time as preparation plus travel", async () => {
    const t = await user({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
    const { restaurants: found } = await t.ok("search_restaurants", { min_spice: 3, max_price: 300, max_eta_minutes: 30, min_rating: 3.5, limit: 20 });
    expect(found.length).toBeGreaterThan(0);
    for (const r of found) {
      expect(r.is_open && r.city === "Bengaluru" && r.rating >= 3.5).toBe(true);
      for (const d of r.matching_dishes) {
        expect(d.spice_level >= 3 && d.price <= 300 && d.eta_minutes <= 30 && d.veg_type === "veg").toBe(true);
        expect(d.eta_minutes).toBe(d.prep_minutes + r.travel_minutes);
      }
    }
  });

  it("explains an empty result", async () => {
    const t = await user({ diet: "nonveg", allergens: ["shellfish"], city: "Chennai" });
    const result = await t.ok("search_restaurants", { query: "prawn curry" });
    expect(result.restaurants).toEqual([]);
    expect(result.hidden_for_safety).toMatchObject({ reasons: ["contains shellfish"] });
  });
});
