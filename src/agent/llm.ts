import { config } from "../config.js";
import type { ChatMessage, ToolCall } from "./types.js";

export interface LlmReply { text: string; toolCalls: ToolCall[]; inputTokens: number; outputTokens: number }

interface Delta { content?: string | null; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string }; extra_content?: unknown }[] }

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(body: unknown): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(`${config.llm.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.llm.apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(config.llm.timeoutMs),
    });
    if (response.ok) return response;
    const busy = response.status === 429 || response.status >= 500;
    if (!busy || attempt === 2) throw new Error(`LLM ${response.status}: ${(await response.text()).slice(0, 300)}`);
    await response.body?.cancel();
    await wait(Math.min(Number(response.headers.get("retry-after")) * 1000 || 1500 * 3 ** attempt, 10_000));
  }
}

/** One streamed call to any OpenAI-compatible endpoint. */
export async function complete(messages: ChatMessage[], tools: unknown[], onText: (delta: string) => void): Promise<LlmReply> {
  const response = await request({ model: config.llm.model, messages, tools, stream: true, stream_options: { include_usage: true } });
  const reply: LlmReply = { text: "", toolCalls: [], inputTokens: 0, outputTokens: 0 };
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
