import { config } from "../config.js";
import type { ChatMessage, ToolCall } from "./types.js";

export interface LlmReply { text: string; toolCalls: ToolCall[]; inputTokens: number; outputTokens: number; /** Time spent on pacing and retries before the answer. */ waitedMs: number }

interface Delta { content?: string | null; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string }; extra_content?: unknown }[] }

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The provider refused or didn't answer. `retryMs` is null when trying again soon can't help. */
class LlmError extends Error {
  constructor(message: string, readonly retryMs: number | null) {
    super(message);
  }
}

async function readFailure(response: Response): Promise<LlmError> {
  const body = await response.text();
  const message = `LLM ${response.status}: ${body.replace(/\s+/g, " ").slice(0, 300)}`;
  if (response.status !== 429 && response.status < 500) return new LlmError(message, null);
  if (/PerDay/i.test(body)) return new LlmError(`LLM 429: the daily quota for ${config.llm.model} is used up.`, null);
  // Gemini says how long to wait in the body, other providers in a header.
  const seconds = Number(/"retryDelay":\s*"([\d.]+)s"/.exec(body)?.[1] ?? /(?:retry|again) in ([\d.]+)s/i.exec(body)?.[1] ?? response.headers.get("retry-after"));
  return new LlmError(message, seconds ? seconds * 1000 + 500 : 0);
}

let nextSlot = 0;
/** Spreads requests evenly, so that a run of them stays under a per-minute limit. */
async function takeTurn() {
  if (!config.llm.maxRpm) return;
  const now = Date.now();
  const at = Math.max(now, nextSlot);
  nextSlot = at + 60_000 / config.llm.maxRpm;
  if (at > now) await wait(at - now);
}

/** One reply from any OpenAI-compatible endpoint, streamed. Tries again after a busy or slow answer. */
export async function complete(messages: ChatMessage[], tools: unknown[], onText: (delta: string) => void): Promise<LlmReply> {
  const asked = Date.now();
  let spoke = false;
  for (let attempt = 1; ; attempt++) {
    await takeTurn();
    const waitedMs = Date.now() - asked;
    try {
      const reply = await stream(messages, tools, (delta) => {
        spoke = true;
        onText(delta);
      });
      return { ...reply, waitedMs };
    } catch (error) {
      const retryMs = error instanceof LlmError ? error.retryMs : 0;
      // Text that the user already saw can't be taken back, so a half-finished answer is not repeated.
      if (retryMs === null || spoke || attempt >= config.llm.attempts || retryMs > config.llm.maxWaitMs) throw error;
      await wait(retryMs || Math.min(1500 * 3 ** (attempt - 1), config.llm.maxWaitMs));
    }
  }
}

async function stream(messages: ChatMessage[], tools: unknown[], onText: (delta: string) => void): Promise<Omit<LlmReply, "waitedMs">> {
  const response = await fetch(`${config.llm.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.llm.apiKey}` },
    body: JSON.stringify({ model: config.llm.model, messages, tools, stream: true, stream_options: { include_usage: true } }),
    signal: AbortSignal.timeout(config.llm.timeoutMs),
  });
  if (!response.ok) throw await readFailure(response);
  const reply: Omit<LlmReply, "waitedMs"> = { text: "", toolCalls: [], inputTokens: 0, outputTokens: 0 };
  const decoder = new TextDecoder();
  let buffer = "";

  const readLine = (line: string) => {
    const data = line.startsWith("data:") ? line.slice(5).trim() : "";
    if (!data || data === "[DONE]") return;
    const chunk = JSON.parse(data) as { choices?: { delta?: Delta }[]; usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } };
    if (chunk.usage) {
      reply.inputTokens = chunk.usage.prompt_tokens ?? 0;
      // Thinking tokens are billed as output, and some providers count them only in the total.
      reply.outputTokens = Math.max(chunk.usage.completion_tokens ?? 0, (chunk.usage.total_tokens ?? 0) - reply.inputTokens);
    }
    const delta = chunk.choices?.[0]?.delta;
    if (delta?.content) {
      reply.text += delta.content;
      onText(delta.content);
    }
    for (const part of delta?.tool_calls ?? []) {
      // A part with a new id starts a new call, even when a provider leaves the index out.
      const index = part.index ?? (part.id ? reply.toolCalls.length : reply.toolCalls.length - 1);
      const call = (reply.toolCalls[index] ??= { id: "", type: "function", function: { name: "", arguments: "" } });
      call.id ||= part.id ?? "";
      call.function.name ||= part.function?.name ?? "";
      call.function.arguments += part.function?.arguments ?? "";
      // Gemini puts its thought signature here and needs it back unchanged.
      if (part.extra_content) call.extra_content = part.extra_content;
    }
  };

  for await (const bytes of response.body!) {
    buffer += decoder.decode(bytes, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop()!;
    lines.forEach(readLine);
  }
  readLine(buffer);
  reply.toolCalls = reply.toolCalls.filter(Boolean).map((c, i) => ({ ...c, id: c.id || `call_${i}` }));
  return reply;
}
