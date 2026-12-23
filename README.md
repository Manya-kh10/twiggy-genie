# Twiggy and Genie

Order food by talking to an assistant. This repo has three parts, which run as one service:

- **Twiggy Commerce API**: restaurants, menus, carts, orders and an order simulator, seeded from the 120-restaurant dataset.
- **Twiggy MCP server** at `/mcp`: the same shop as tools for Claude, Cursor or any other MCP client.
- **Genie**: Twiggy's own web chat. It uses the same MCP tools, over the same endpoint.

Live app: _add the URL after deploying_

## Run it

You need Node 20.19 or later. There is no database to install: without a `DATABASE_URL`, it uses Postgres embedded in the process (PGlite).

```sh
npm install
npm run build
npm start          # http://localhost:3000
```

For a real model, copy `.env.example` to `.env` and set `LLM_API_KEY`. The default is Gemini 3.8 Flash, with a key from [Google AI Studio](https://aistudio.google.com/apikey). For Groq or OpenRouter, change `LLM_BASE_URL` and `LLM_MODEL`. Without a key, Genie runs on a rule-based planner that covers common requests.

## Get a test token

```sh
curl -X POST http://localhost:3000/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500}'
# {"token": "twg_eval_...", "user_id": "...", "mcp_url": "http://localhost:3000/mcp"}
```

Each call makes a new user with that profile. The token lasts 2 days and works as the bearer token for `/mcp` and for `/api`. People with an account get a token from **Connect** in the web app.

This endpoint is open because the brief asks for it. It can only create new, empty users, and it is rate limited.

## Connect an MCP client

**MCP Inspector**

```sh
npx @modelcontextprotocol/inspector --cli http://localhost:3000/mcp --transport http \
  --method tools/list --header "Authorization: Bearer $TOKEN"
```

**Cursor**, in `.cursor/mcp.json`:

```json
{ "mcpServers": { "twiggy": { "url": "https://YOUR-HOST/mcp", "headers": { "Authorization": "Bearer YOUR-TOKEN" } } } }
```

**Claude Desktop**, in `claude_desktop_config.json`, through the `mcp-remote` bridge, which can send a header:

```json
{ "mcpServers": { "twiggy": { "command": "npx", "args": ["-y", "mcp-remote", "https://YOUR-HOST/mcp", "--header", "Authorization:${AUTH}"], "env": { "AUTH": "Bearer YOUR-TOKEN" } } } }
```

| Tool | What it does |
|---|---|
| `search_restaurants` | Finds dishes by name, cuisine, veg, price, rating, spice and delivery time. Leaves out what the user can't have, and says how many and why. |
| `get_menu` | The whole menu. Dishes the user can't have are marked `orderable: false`, with the reason. |
| `add_to_cart` | Adds a dish, or swaps one with `replace_dish_id`. |
| `update_cart_item` | Sets a quantity. 0 removes the dish. |
| `view_cart` | The cart with total, delivery time and limits. |
| `preview_order` | Checks everything and returns a `confirmation_id`. |
| `place_order` | Needs that `confirmation_id`. |
| `track_order`, `cancel_order` | Status, and cancelling until the restaurant starts cooking. |
| `get_usual_orders` | What the user orders most. |

A refused call has `isError: true`, and its text is JSON: `{"error": {"code": "ALLERGEN_BLOCKED", "message": "..."}}`.

## Rules that code enforces

- **No order without a confirmation.** A `confirmation_id` belongs to one user and one exact cart, works once, and expires after 10 minutes. Any change to the cart, address or profile makes it useless.
- **Above ₹2,000, two confirmations.** The first `place_order` orders nothing. It returns a second id to use after asking again.
- **Allergens and diet** are checked in search, menu, cart, preview and order, by one function. A tool call can make them stricter, never looser.
- **Spending limits** that the user states are enforced for the cart. The profile's default budget caps the dish price in a search and adds a warning to the cart.
- **Injected text in restaurant descriptions** never reaches a model or a user. Tools return a description made from the cuisine, city and rating.
- **The delivery address** comes only from the profile. No tool accepts one.

[ARCHITECTURE.md](ARCHITECTURE.md) explains how and why.

## Evals

```sh
npm run eval                         # the model if LLM_API_KEY is set, otherwise the rules
npm run eval -- --planner=rules
npm run eval -- --only=1,5,6         # prints the transcripts
npm run eval -- --url=https://YOUR-HOST
```

The script runs all 40 sample intents end to end. Each gets a new user, talks to `/api/chat`, and says yes to previews until an order is placed. Previews are judged against the dataset files, not against the server's own answers. It also runs 8 multi-turn scenarios of our own: edits, swaps, Hinglish and restaurants with injected descriptions.

| | Rule-based planner, no model | Gemini 3.8 Flash |
|---|---|---|
| Sample intents passed | 40 of 40 | not run yet |
| Multi-turn scenarios passed | 8 of 8 | not run yet |
| Constraint violations | 0 | not run yet |
| Average tool calls per intent | 5.7 | not run yet |
| Median latency per turn | 113 ms | not run yet |
| Average cost per intent | $0 | not run yet |

Read these numbers with care. We wrote the rules while looking at these intents, so 40 of 40 shows that the flow and the guardrails work. It does not show how the rules do on requests they have not seen. Full results are in [`evals/results`](evals/results).

**What failed, and what we changed.** The [first run](evals/results/rules-first-run.md) passed 39 of 40 intents and 6 of 8 scenarios.

- "Order something from Dosa House 41" failed, because the planner took "dosa" from the restaurant's name as the dish. Now the restaurant's name is taken out before dish words are read.
- "A dessert under 150" in Hyderabad failed, because the city has no dessert restaurant and no dish at that price. Genie was right to say so, and the check was wrong. The script now looks in the dataset for whether a request can be met, and expects a clear no when it can't.

**What the dataset can't do.** Pune has no biryani restaurant, so "10 paneer biryanis for the office" can't be filled there. Genie says so and offers 10 of another paneer dish, which still goes over ₹2,000 and gets the second question.

## Tests

```sh
npm test            # rules, MCP, chat, accounts, simulator
npm run typecheck
npm run smoke -- https://YOUR-HOST    # one order through MCP, against a running server
```

Set `TEST_DATABASE_URL` to an empty database to run the tests on a real Postgres server, one file at a time.

## Deploy

`render.yaml` and the `Dockerfile` deploy it to Render as one web service. In Render, choose **New, Blueprint**, pick this repo, and enter `LLM_API_KEY` and a `DATABASE_URL` from Neon or Supabase. Without a database URL the app still runs, but its data is lost on each deploy.

Run one instance. Live updates and rate limits are kept in memory.

## Bonus features

- **Voice**: the microphone button takes speech, and Genie speaks its answer. It needs a browser with the Web Speech API, such as Chrome.
- **Hinglish**: "kuch teekha 300 se kam", and a "haan ji" to confirm.
- **Group orders**: "Let friends add dishes" makes a link. Friends pick from dishes that fit the host's diet and allergens, and only the host can order.
- **Time of day**: the first suggestions follow the clock in India.

## Choices worth knowing

- Prices include taxes and delivery, because the dataset has no fees. The total is the sum of the dishes.
- `is_open` decides if a restaurant takes orders, as the dataset's README says. `open_hours` is shown but not enforced.
- Delivery time is the longest preparation time in the cart plus travel, at 25 km/h over 1.3 times the straight-line distance.
- Addresses are placed by city and a short list of areas, not by a geocoding service.
- The simulator spends about 20 seconds in each stage. `SIM_STAGE_SECONDS` changes that.
