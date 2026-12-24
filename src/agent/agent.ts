import { randomUUID } from "node:crypto";
import { config } from "../config.js";
import type { Db } from "../db/client.js";
import type { User } from "../domain/types.js";
import type { OrderView } from "../services/orders.js";
import { planWithLlm, type Usage } from "./llm-planner.js";
import { isPlainNo, isPlainYes, mergeLimits, readLimits } from "./policy.js";
import { planWithRules } from "./rules-planner.js";
import { Toolbox } from "./toolbox.js";
import { freshState, type AgentEvent, type ConversationState, type DisplayMessage, type Preview, type TurnStats } from "./types.js";

interface Conversation { id: string; messages: DisplayMessage[]; state: ConversationState }

export async function loadConversation(db: Db, user: User, id?: string): Promise<Conversation> {
  const [row] = id ? await db.query<Conversation>("SELECT id, messages, state FROM conversations WHERE id = $1 AND user_id = $2", [id, user.id]) : [];
  return row ? { ...row, state: { ...freshState(), ...row.state } } : { id: randomUUID(), messages: [], state: freshState() };
}

export async function latestConversation(db: Db, user: User) {
  const [row] = await db.query<{ id: string; messages: DisplayMessage[] }>("SELECT id, messages FROM conversations WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 1", [user.id]);
  return row ?? null;
}

const save = (db: Db, user: User, c: Conversation) =>
  db.query(
    `INSERT INTO conversations (id, user_id, messages, state) VALUES ($1, $2, $3::jsonb, $4::jsonb)
     ON CONFLICT (id) DO UPDATE SET messages = EXCLUDED.messages, state = EXCLUDED.state, updated_at = now()`,
    [c.id, user.id, JSON.stringify(c.messages.slice(-100)), JSON.stringify(c.state)],
  );

const confirmQuestion = (p: Preview, user: User) =>
  `${user.budget && p.total > user.budget ? `This is over your usual budget of ₹${user.budget}. ` : ""}The total is ₹${p.total}, and it should arrive in about ${p.eta_minutes} minutes. Reply "yes" to order, or tell me what to change.`;

export interface TurnInput { db: Db; user: User; token: string; mcpUrl: string; message: string; conversationId?: string; planner?: "llm" | "rules"; emit: (event: AgentEvent) => void }

/**
 * One user message. Code owns the start and the end of every turn: it reads limits and the yes, and it makes the preview.
 * The planner, a model or the rules, only works on the part in between.
 */
export async function runTurn({ db, user, token, mcpUrl, message, conversationId, planner, emit }: TurnInput) {
  const started = Date.now();
  const conversation = await loadConversation(db, user, conversationId);
  const { state } = conversation;
  const usage: Usage = { input: 0, output: 0, waitedMs: 0 };
  const stats = { planner: planner ?? (config.llm.apiKey ? "llm" : "rules"), fell_back: false } as Pick<TurnStats, "planner" | "fell_back">;

  const shown: Extract<DisplayMessage, { role: "genie" }> = { role: "genie", text: "", tools: [] };
  const names = new Map<string, string>();
  const send = (event: AgentEvent) => {
    if (event.type === "text") shown.text += event.delta;
    if (event.type === "tool_start") names.set(event.id, event.name);
    if (event.type === "tool_end") shown.tools.push({ name: names.get(event.id)!, ok: event.ok, summary: event.summary, ms: event.ms });
    if (event.type === "preview") shown.preview = event.preview;
    if (event.type === "order") shown.order = event.order;
    emit(event);
  };
  const say = (delta: string) => send({ type: "text", delta });

  state.limits = mergeLimits(state.limits, readLimits(message));
  const pending = state.pending;
  state.pending = null; // A yes counts only for the preview right above it.
  const tools = await Toolbox.connect(mcpUrl, token, state, message, send);
  try {
    if (pending && isPlainYes(message)) {
      stats.planner = "code";
      await confirm(tools, state, user, pending.confirmation_id, send);
    } else if (pending && isPlainNo(message)) {
      stats.planner = "code";
      say("Okay, I haven't ordered anything. Your cart is still there. What would you like to change?");
    } else {
      const askedBefore = state.asked;
      if (stats.planner === "llm") {
        try {
          await planWithLlm(tools, state, user, message, say, usage);
        } catch (error) {
          console.error("llm planner:", error instanceof Error ? error.message : error);
          stats.fell_back = true;
          // Starting again is safe only while nothing has been changed or said.
          if (!tools.cartChanged && !shown.text) await planWithRules(tools, state, user, message, say);
          else say(" I had trouble finishing that. Please check the cart.");
        }
      } else {
        await planWithRules(tools, state, user, message, say);
      }
      // One question at a time: after a question, the next turn is told to act.
      state.asked = !askedBefore && /\?\s*$/.test(shown.text);
      await finishWithPreview(tools, state, user, send);
    }
  } finally {
    await tools.close();
  }

  if (!shown.text.trim()) say("Sorry, I didn't get that. What would you like to eat?");
  // The model must see what the app said for it, or it won't know what the next message answers.
  const last = state.history.at(-1);
  if (stats.planner === "llm" && !stats.fell_back && last?.role === "assistant" && !last.tool_calls) last.content = shown.text;
  else state.history.push({ role: "user", content: message }, { role: "assistant", content: shown.text });

  conversation.messages.push({ role: "user", text: message }, shown);
  await save(db, user, conversation);
  send({
    type: "done", conversation_id: conversation.id,
    stats: {
      ...stats, tool_calls: tools.calls, input_tokens: usage.input, output_tokens: usage.output, ms: Date.now() - started, waited_ms: usage.waitedMs,
      cost_usd: (usage.input * config.llm.priceInput + usage.output * config.llm.priceOutput) / 1e6,
    },
  });
}

/** The only path to place_order. It runs when the whole message is a yes and the last thing shown was a preview. */
async function confirm(tools: Toolbox, state: ConversationState, user: User, confirmationId: string, send: (event: AgentEvent) => void) {
  const say = (delta: string) => send({ type: "text", delta });
  const placed = await tools.call<OrderView>("place_order", { confirmation_id: confirmationId });
  if (placed.ok) {
    state.limits = { ...state.limits, maxTotal: undefined };
    send({ type: "order", order: placed.data });
    return say(`Your order is placed. ${placed.data.restaurant.name} has it, and it should arrive in about ${placed.data.eta_minutes} minutes. I'll post updates here.`);
  }
  if (placed.error.code === "SECOND_CONFIRMATION_REQUIRED") {
    state.pending = { confirmation_id: String(placed.error.confirmation_id) };
    return say(`This order is ₹${placed.error.total}, which is over ₹${config.highValueLimit}, so I'm checking once more. Reply "yes" again to place it.`);
  }
  if (["CONFIRMATION_EXPIRED", "CART_CHANGED", "CONFIRMATION_INVALID"].includes(placed.error.code)) {
    say("The cart or your details changed, or the preview got too old, so I haven't ordered. Here is the latest preview. ");
    await tools.call("preview_order");
    return finishWithPreview(tools, state, user, send);
  }
  say(`I couldn't place the order. ${placed.error.message}`);
}

/** A changed cart always ends in a preview, whether or not the planner thought of it. */
async function finishWithPreview(tools: Toolbox, state: ConversationState, user: User, send: (event: AgentEvent) => void) {
  if (tools.cartChanged && !tools.cartEmpty && !tools.preview) await tools.call("preview_order");
  if (!tools.preview) return;
  state.pending = { confirmation_id: tools.preview.confirmation_id };
  send({ type: "preview", preview: tools.preview });
  send({ type: "text", delta: `\n\n${confirmQuestion(tools.preview, user)}` });
}
