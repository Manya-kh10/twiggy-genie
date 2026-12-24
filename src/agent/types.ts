import type { CartView } from "../services/cart.js";
import type { OrderView } from "../services/orders.js";
import type { StatedLimits } from "./policy.js";

export type Preview = CartView & { confirmation_id: string; expires_at: string; delivery_address: string; needs_second_confirmation: boolean };

export type AgentEvent =
  | { type: "text"; delta: string }
  | { type: "tool_start"; id: string; name: string; args: Record<string, unknown> }
  | { type: "tool_end"; id: string; ok: boolean; summary: string; ms: number }
  | { type: "cart"; cart: CartView }
  | { type: "preview"; preview: Preview }
  | { type: "order"; order: OrderView }
  | { type: "done"; conversation_id: string; stats: TurnStats };

export interface TurnStats { planner: "llm" | "rules" | "code"; fell_back: boolean; tool_calls: number; input_tokens: number; output_tokens: number; cost_usd: number; ms: number; waited_ms: number }

export interface Offer { dish_id: string; name: string; quantity: number; replace?: boolean }

export interface ConversationState {
  limits: StatedLimits;
  /** Set only by a preview shown in the previous turn. A yes places exactly this. */
  pending: { confirmation_id: string } | null;
  /** A dish the rule-based planner suggested and is waiting to hear about. */
  offer: Offer | null;
  /** The user has been told that ordering elsewhere empties the cart. */
  replaceAsked: boolean;
  /** The last turn was a question from Genie. */
  asked: boolean;
  history: ChatMessage[];
}

export interface ToolCall { id: string; type: "function"; function: { name: string; arguments: string }; extra_content?: unknown }
export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

/** What the web app shows for one message, kept so that a reload brings the chat back. */
export type DisplayMessage =
  | { role: "user"; text: string }
  | { role: "genie"; text: string; tools: { name: string; ok: boolean; summary: string; ms: number }[]; preview?: Preview; order?: OrderView };

export const freshState = (): ConversationState => ({ limits: { allergens: [], diet: null }, pending: null, offer: null, replaceAsked: false, asked: false, history: [] });
