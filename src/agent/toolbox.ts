import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { normaliseDiet, stricterDiet } from "../domain/guardrails.js";
import type { CartView } from "../services/cart.js";
import { asksToCancel, asksToReplaceCart } from "./policy.js";
import type { AgentEvent, ConversationState, Preview } from "./types.js";

export interface ToolError { code: string; message: string; [detail: string]: unknown }
export type ToolResult<T = Record<string, any>> = { ok: true; data: T } | { ok: false; error: ToolError };

const CART_TOOLS = ["add_to_cart", "update_cart_item"];
/** place_order is not here: a model never gets to call it. See Agent.confirm. */
export const MODEL_TOOLS = ["search_restaurants", "get_menu", "add_to_cart", "update_cart_item", "view_cart", "preview_order", "track_order", "cancel_order", "get_usual_orders"];

/**
 * Genie's side of the MCP connection. It speaks to the same /mcp endpoint as Claude or Cursor, with the user's own token,
 * and puts what the user stated into every call before it goes out.
 */
export class Toolbox {
  calls = 0;
  cartChanged = false;
  cartEmpty = false;
  preview: Preview | null = null;

  private constructor(
    private readonly client: Client,
    private readonly state: ConversationState,
    private readonly message: string,
    private readonly emit: (event: AgentEvent) => void,
  ) {}

  static async connect(mcpUrl: string, token: string, state: ConversationState, message: string, emit: (event: AgentEvent) => void) {
    const client = new Client({ name: "genie", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(mcpUrl), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    return new Toolbox(client, state, message, emit);
  }

  close = () => this.client.close();

  async definitions() {
    const { tools } = await this.client.listTools();
    return tools.filter((t) => MODEL_TOOLS.includes(t.name)).map((t) => {
      const { $schema: _, additionalProperties: __, ...parameters } = t.inputSchema as Record<string, unknown>;
      return { type: "function" as const, function: { name: t.name, description: t.description ?? "", parameters } };
    });
  }

  private withStatedLimits(name: string, input: Record<string, unknown>) {
    const args = { ...input };
    const { allergens, diet, maxTotal } = this.state.limits;
    if (name !== "search_restaurants" && !CART_TOOLS.includes(name)) return args;
    const asked = Array.isArray(args.avoid_allergens) ? (args.avoid_allergens as string[]) : [];
    const avoid = [...new Set([...asked, ...allergens])];
    if (avoid.length) args.avoid_allergens = avoid;
    else delete args.avoid_allergens;
    const askedDiet = typeof args.diet === "string" ? normaliseDiet(args.diet) : null;
    const strictest = askedDiet || diet ? stricterDiet(askedDiet ?? "nonveg", diet) : null;
    if (strictest && strictest !== "nonveg") args.diet = strictest;
    else delete args.diet;
    if (name === "search_restaurants") {
      if (maxTotal) args.max_price = Math.min(Number(args.max_price) || Infinity, maxTotal);
    } else {
      // Only the user's own words can set, raise or lift the limit.
      if (maxTotal === undefined) delete args.max_total;
      else args.max_total = maxTotal;
    }
    if (args.replace_cart && !this.state.replaceAsked && !asksToReplaceCart(this.message)) delete args.replace_cart;
    return args;
  }

  async call<T = Record<string, any>>(name: string, input: Record<string, unknown> = {}): Promise<ToolResult<T>> {
    const args = this.withStatedLimits(name, input);
    const id = `t${++this.calls}`;
    const started = Date.now();
    this.emit({ type: "tool_start", id, name, args });
    const result = await this.run(name, args);
    this.emit({ type: "tool_end", id, ok: result.ok, summary: summarise(name, result), ms: Date.now() - started });
    this.observe(name, result);
    return result as ToolResult<T>;
  }

  private async run(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    if (name === "cancel_order" && !asksToCancel(this.message)) {
      return { ok: false, error: { code: "NOT_ASKED", message: "The user did not ask to cancel in this message. Ask them first." } };
    }
    try {
      const result = await this.client.callTool({ name, arguments: args });
      if (!result.isError && result.structuredContent) return { ok: true, data: result.structuredContent as Record<string, any> };
      const text = (result.content as { text?: string }[])[0]?.text ?? "The tool failed.";
      return { ok: false, error: readError(text) };
    } catch (error) {
      return { ok: false, error: { code: "TOOL_FAILED", message: error instanceof Error ? error.message : String(error) } };
    }
  }

  private observe(name: string, result: ToolResult) {
    if (!result.ok) {
      if (result.error.code === "DIFFERENT_RESTAURANT") this.state.replaceAsked = true;
      return;
    }
    if (CART_TOOLS.includes(name)) {
      this.cartChanged = true;
      this.cartEmpty = !(result.data as CartView).items.length;
      this.preview = null;
      this.state.replaceAsked = false;
    }
    if (CART_TOOLS.includes(name) || name === "view_cart") this.emit({ type: "cart", cart: result.data as CartView });
    if (name === "preview_order") this.preview = result.data as Preview;
  }
}

/** Our own errors are JSON. A message from the MCP SDK, such as a failed input check, is plain text. */
function readError(text: string): ToolError {
  try {
    return (JSON.parse(text) as { error: ToolError }).error;
  } catch {
    return { code: "INVALID_INPUT", message: text };
  }
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function summarise(name: string, result: ToolResult): string {
  if (!result.ok) return result.error.message;
  const d = result.data;
  switch (name) {
    case "search_restaurants": {
      const dishes = d.restaurants.reduce((n: number, r: { match_count: number }) => n + r.match_count, 0);
      const hidden = d.hidden_for_safety.dishes ? `, ${d.hidden_for_safety.dishes} hidden for your diet or allergens` : "";
      return `${plural(dishes, "dish", "dishes")} at ${plural(d.restaurants.length, "restaurant", "restaurants")}${hidden}`;
    }
    case "get_menu": return `${d.restaurant.name}: ${d.dishes.filter((x: { orderable: boolean }) => x.orderable).length} of ${d.dishes.length} dishes suit you`;
    case "add_to_cart":
    case "update_cart_item":
    case "view_cart": return d.items.length ? `${d.items.map((i: { quantity: number; name: string }) => `${i.quantity} × ${i.name}`).join(", ")}, ₹${d.total}` : "The cart is empty";
    case "preview_order": return `₹${d.total}, about ${d.eta_minutes} min`;
    case "place_order":
    case "track_order":
    case "cancel_order": return `${d.order_id}: ${d.status.toLowerCase().replace(/_/g, " ")}`;
    case "get_usual_orders": return d.usuals.length ? d.usuals.map((u: { name: string }) => u.name).join(", ") : "No past orders yet";
    default: return "Done";
  }
}
