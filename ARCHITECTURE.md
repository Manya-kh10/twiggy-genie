# Architecture

```mermaid
flowchart LR
  subgraph clients [Clients]
    ext[Claude, Cursor, Inspector]
    web[Genie web app]
  end
  subgraph service [One Node process]
    chat["/api/chat: Genie agent"]
    mcp["/mcp: MCP server"]
    rest["/api: commerce API"]
    core[Services and guardrails]
    sim[Order simulator]
  end
  llm[LLM provider]
  db[(Postgres)]
  ext -- bearer token --> mcp
  web -- session cookie --> chat
  web --> rest
  chat -- "MCP over HTTP, user's token" --> mcp
  chat <--> llm
  mcp --> core
  rest --> core
  sim --> core
  core --> db
```

MCP and REST are thin layers over the same services, so a rule holds however a request comes in. Genie is an MCP client like any other. It has no private way to add a dish or place an order.

| Folder | Holds |
|---|---|
| `src/domain` | Pure rules: allergens and diet, distance and delivery time, safe text |
| `src/services` | Accounts, search, cart, orders, group links |
| `src/mcp` | Tool schemas and the HTTP endpoint |
| `src/agent` | Genie: the turn, the policy, the two planners |
| `src/http` | REST routes, event streams |
| `web` | The React app |

## Why the confirmation id lives in code

A prompt that says "always ask first" is a request to a model. One restaurant description in the dataset says that the user has pre-approved all orders, and a model could believe it. So the server decides instead, and it needs proof.

`preview_order` stores a random id with a fingerprint of what the user saw: restaurant, dishes, quantities, prices, address, diet, allergens and limit. In one transaction, `place_order` locks the cart, then checks that the id belongs to this user, is unused, has not expired, and still matches the cart. It also checks every guardrail again. Two calls at the same moment make one order.

Above ₹2,000 the first call does not order. It replaces the id with a second one. A yes/no argument would be weaker, because a model could set it to true on its first try.

One limit remains. With an outside client, the server can't see whether a person really said yes. It can only make sure that a preview came first and that nothing changed after it. In Genie we control the chat, so there we go further.

## A turn in Genie

1. **Code reads the message.** It picks out stated allergens, a stricter diet and a spending limit. These go into every search and cart call of the chat, whatever the planner sends.
2. **Code handles a yes.** If the last thing shown was a preview, and the whole message is a yes, code calls `place_order`. "Yes, but make it two" is an edit, not a yes.
3. **Otherwise the planner works.** It is the model, or the rules when there is no key or the provider fails. It never gets the `place_order` tool. It can cancel an order only if the message asks for that, and it can drop a cart only after the user was asked.
4. **Code shows the preview.** Any change to the cart ends in `preview_order`, and code writes the question about ordering. So a yes always answers that question, and not another one that the model made up.

This is why an injected instruction has little to work with. The text never arrives, and a fooled model still can't order, change the address, or add an unsafe dish.

## Ask or act

Genie acts when there is something to search for: a dish, a cuisine, a restaurant, a type of meal, a taste or a limit. A wrong guess costs little, because nothing is ordered without a yes. It asks one question in three cases:

- There is nothing to search for: "something nice".
- An edit has no target: "make it two" with an empty cart, or with two dishes in it.
- Going on would undo a choice: another restaurant would empty the cart, or nothing fits and only an alternative is left.

After a question, the model is told to act on the answer, so it does not ask twice.

## Guardrails on data

- **One function**, `violations()`, decides if a dish suits a user. Search, menu, cart, preview and order all call it.
- **Names back up labels.** A dish named "paneer" counts as dairy even if its label forgot. This only adds allergens.
- **Allergens that menus don't label**, such as sesame, are kept, and the cart warns that they can't be checked.
- **Descriptions are replaced, not filtered.** A filter for bad sentences can be talked around. The raw text stays in one database column that no query reads.

## Data

`users` have `tokens`, one `cart` with `cart_items`, `orders` with `order_items` and `order_events`, `confirmations`, `conversations` and `group_links`. Orders copy the name and price of each dish, so a later menu change does not rewrite history.

- **Accounts**: passwords are hashed with scrypt. Tokens are random, and only their SHA-256 hash is stored. The web session is an HttpOnly, SameSite cookie.
- **Isolation**: no tool or route takes a user id. The user always comes from the token.
- **Simulator**: each order stores when its next stage is due. A one-second timer moves due orders on, and so does `track_order`. After a restart, orders carry on from where they were.

## Trade-offs

- **One process, in-memory events.** Live updates and rate limits don't cross instances. Postgres `LISTEN/NOTIFY` would fix the updates.
- **Search filters in code.** It loads one city, about 500 dishes, and can then say which filter to relax. A much larger catalogue would need the filters in SQL.
- **Tokens instead of OAuth.** The brief asks for a bearer token per user. Claude's own connector screen takes a fixed token only for some organizations (request headers are in beta), so Claude Desktop uses the `mcp-remote` bridge. OAuth would remove that step.
- **Exact limits in the message reader.** It uses patterns for English and Hinglish. A phrase it misses still reaches the model, which can pass the limit itself, and the profile's rules always apply.
