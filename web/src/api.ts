import type { AgentEvent } from "../../src/agent/types";
import type { UserEvent } from "../../src/services/events";

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<T> {
  const response = await fetch(`/api${path}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(data.error?.message ?? "Twiggy can't be reached. Try again.", response.status);
  return data as T;
}

export type StreamEvent = AgentEvent | { type: "error"; message: string };

/** Sends a message and calls back for each event as it arrives. */
export async function streamChat(message: string, conversationId: string | undefined, onEvent: (event: StreamEvent) => void) {
  const response = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message, conversation_id: conversationId }) });
  if (!response.ok || !response.body) {
    const data = await response.json().catch(() => ({}));
    throw new ApiError(data.error?.message ?? "Genie can't be reached. Try again.", response.status);
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += value;
    const parts = buffer.split("\n\n");
    buffer = parts.pop()!;
    for (const part of parts) if (part.startsWith("data: ")) onEvent(JSON.parse(part.slice(6)));
  }
}

export function listen(onEvent: (event: UserEvent) => void, onReconnect: () => void) {
  const source = new EventSource("/api/events");
  let opened = false;
  source.onmessage = (e) => onEvent(JSON.parse(e.data));
  source.onopen = () => {
    if (opened) onReconnect();
    opened = true;
  };
  return () => source.close();
}
