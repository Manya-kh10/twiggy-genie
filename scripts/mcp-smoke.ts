/** Checks a running server from the outside, as an MCP client: npm run smoke -- https://your-deployment */
import { evalToken, mcp, type Server } from "../tests/helpers.js";

const server = { url: (process.argv[2] ?? "http://localhost:3000").replace(/\/$/, "") } as Server;
const tools = await mcp(server, await evalToken(server, { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 }));

const { restaurants } = await tools.ok("search_restaurants", { min_spice: 3, max_price: 300, max_eta_minutes: 45 });
const dish = restaurants[0].matching_dishes[0];
console.log(`Found ${dish.name} at ${restaurants[0].name}, ₹${dish.price}, ${dish.eta_minutes} min`);
await tools.ok("add_to_cart", { dish_id: dish.id });
console.log("Without a confirmation:", (await tools.fails("place_order", { confirmation_id: "made-up" })).code);
const preview = await tools.ok("preview_order");
const order = await tools.ok("place_order", { confirmation_id: preview.confirmation_id });
console.log(`Placed ${order.order_id}: ${order.status}`);
console.log(`Cancelled: ${(await tools.ok("cancel_order", { order_id: order.order_id })).status}`);
await tools.client.close();
