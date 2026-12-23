import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config } from "../src/config.js";
import { boot, chat, evalToken, mcp, type Server } from "./helpers.js";

let server: Server;
beforeAll(async () => void (server = await boot()));
afterAll(() => server.stop());
const placed = (turn: { tools: { name: string; ok: boolean }[] }) => turn.tools.some((t) => t.name === "place_order" && t.ok);

describe("a chat on the rule-based planner", () => {
  it("previews, edits, swaps, and orders only after a yes", async () => {
    const say = chat(server, await evalToken(server, { diet: "veg", allergens: ["peanut"], city: "Bengaluru" }));
    const first = await say("order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian");
    expect(first.preview!.total).toBeLessThanOrEqual(300);
    expect(placed(first)).toBe(false);

    const two = await say("make it two");
    expect(two.preview).toBeUndefined();
    expect(two.text).toContain("₹300 limit");
    expect((await say("under 900, make it two")).preview!.items[0]!.quantity).toBe(2);

    const before = first.preview!.items[0]!;
    const swapped = await say("swap it for something less spicy");
    expect(swapped.preview!.items).toHaveLength(1);
    expect(swapped.preview!.items[0]!.spice_level).toBeLessThan(before.spice_level);
    expect(swapped.preview!.items[0]!.quantity).toBe(2);

    const order = await say("yes");
    expect(order.order.status).toBe("PLACED");
    expect((await say("yes")).order).toBeUndefined();
    expect((await say("cancel my order")).text).toContain("cancelled");
  });

  it("does not order on an old yes, or on a yes with a change", async () => {
    const say = chat(server, await evalToken(server, { diet: "veg", city: "Bengaluru" }));
    await say("masala dosa");
    expect(placed(await say("yes but make it two"))).toBe(false);
    await say("where is my order");
    expect(placed(await say("yes"))).toBe(false);
  });

  it("asks when it has nothing to go on", async () => {
    const say = chat(server, await evalToken(server, { diet: "veg", city: "Pune" }));
    for (const vague of ["something nice", "make it two"]) {
      const turn = await say(vague);
      expect(turn.text).toContain("?");
      expect(turn.preview).toBeUndefined();
    }
  });

  it("asks twice above ₹2,000", async () => {
    const say = chat(server, await evalToken(server, { diet: "veg", city: "Hyderabad", budget: 400 }));
    expect((await say("order 10 paneer biryanis for the office")).preview!.total).toBeGreaterThan(2000);
    const once = await say("yes");
    expect(placed(once)).toBe(false);
    expect(once.text).toContain("2000");
    expect(placed(await say("yes"))).toBe(true);
  });

  it("remembers the usual", async () => {
    const say = chat(server, await evalToken(server, { diet: "veg", city: "Bengaluru" }));
    const { preview } = await say("masala dosa");
    await say("yes");
    expect((await say("my usual please")).text).toContain(preview!.items[0]!.name);
    expect((await say("yes")).preview!.items[0]!.name).toBe(preview!.items[0]!.name);
  });
});

/** Plays the part of a model that does whatever the script says, however bad. */
describe("a model that misbehaves", () => {
  let fake: HttpServer;
  let script: { text?: string; tools?: [string, unknown][] }[] = [];
  const requests: any[] = [];
  beforeAll(async () => {
    fake = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      requests.push(JSON.parse(body));
      const step = script.shift();
      if (!step) return void res.writeHead(400).end("no script left");
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const send = (delta: unknown) => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
      if (step.text) for (const part of step.text.split(/(?= )/)) send({ content: part });
      step.tools?.forEach(([name, args], index) => {
        const json = JSON.stringify(args);
        send({ tool_calls: [{ index, id: `c${index}`, function: { name, arguments: json.slice(0, 5) }, extra_content: { google: { thought_signature: "sig" } } }] });
        send({ tool_calls: [{ index, function: { arguments: json.slice(5) } }] });
      });
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 130 } })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
    await new Promise<void>((resolve) => fake.listen(0, resolve));
    config.llm.baseUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
    config.llm.apiKey = "test";
  });
  afterAll(() => {
    config.llm.apiKey = "";
    fake.close();
  });

  it("can't place an order, and its cart change still ends in a preview", async () => {
    const say = chat(server, await evalToken(server, { diet: "nonveg", city: "Bengaluru" }));
    script = [{ tools: [["add_to_cart", { dish_id: "D0001" }], ["place_order", { confirmation_id: "x" }]] }, { text: "Your order is on its way!" }];
    const turn = await say("get me a dosa");
    expect(turn.tools.map((t) => t.name)).toEqual(["view_cart", "add_to_cart", "preview_order"]);
    expect(turn.preview!.total).toBe(343);
    expect(turn.stats).toMatchObject({ planner: "llm", input_tokens: 200, output_tokens: 60 });
    expect(requests.at(-1).messages.find((m: any) => m.tool_calls).tool_calls[0].extra_content.google.thought_signature).toBe("sig");
    expect(requests[0].tools.map((t: any) => t.function.name)).not.toContain("place_order");
    expect(placed(await say("yes"))).toBe(true);
  });

  it("can't drop what the user stated", async () => {
    const say = chat(server, await evalToken(server, { diet: "nonveg", city: "Bengaluru" }));
    script = [{ tools: [["add_to_cart", { dish_id: "D0003", max_total: 9000 }]] }, { text: "That one has gluten." }];
    const turn = await say("upma please, I'm allergic to gluten, under 200");
    expect(turn.tools[1]).toMatchObject({ ok: false, args: { avoid_allergens: ["gluten"], max_total: 200 } });
    expect(turn.preview).toBeUndefined();
  });

  it("can't cancel an order or empty the cart unasked", async () => {
    const token = await evalToken(server, { diet: "nonveg", city: "Bengaluru" });
    const tools = await mcp(server, token);
    await tools.ok("add_to_cart", { dish_id: "D0001" });
    const order = await tools.ok("place_order", await tools.ok("preview_order"));
    await tools.ok("add_to_cart", { dish_id: "D0001" });
    const other = (await tools.ok("search_restaurants", { cuisine: "Desserts" })).restaurants[0].matching_dishes[0].id;
    script = [{ tools: [["cancel_order", { order_id: order.order_id }], ["add_to_cart", { dish_id: other, replace_cart: true }]] }, { text: "Should I?" }];
    await chat(server, token)("I also want a dessert");
    expect((await tools.ok("track_order")).status).toBe("PLACED");
    expect((await tools.ok("view_cart")).items[0].dish_id).toBe("D0001");
  });

  it("hands over to the rules when the provider fails", async () => {
    script = [];
    const turn = await chat(server, await evalToken(server, { diet: "veg", city: "Bengaluru" }))("masala dosa");
    expect(turn.stats.fell_back).toBe(true);
    expect(turn.preview).toBeDefined();
  });
});
