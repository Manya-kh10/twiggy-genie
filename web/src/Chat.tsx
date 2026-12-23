import { useEffect, useRef, useState } from "react";
import type { Preview } from "../../src/agent/types";
import { VegMark } from "./ui";
import { canListen, listenOnce } from "./voice";

export interface ToolRow { id: string; name: string; summary?: string; ok?: boolean; ms?: number }
export type Message =
  | { role: "user"; text: string }
  | { role: "genie"; text: string; tools: ToolRow[]; preview?: Preview; streaming?: boolean; failed?: boolean }
  | { role: "update"; text: string };

const TOOL_LABELS: Record<string, string> = {
  search_restaurants: "Searched restaurants", get_menu: "Read the menu", add_to_cart: "Added to cart", update_cart_item: "Changed the cart", view_cart: "Checked the cart",
  preview_order: "Prepared the preview", place_order: "Placed the order", track_order: "Checked the order", cancel_order: "Cancelled the order", get_usual_orders: "Looked up your usual",
};

function Trace({ tools, streaming }: { tools: ToolRow[]; streaming?: boolean }) {
  if (!tools.length) return null;
  const current = tools.at(-1)!;
  return (
    <details className="trace">
      <summary>{streaming && !current.summary ? `${TOOL_LABELS[current.name]}…` : `${tools.length} ${tools.length === 1 ? "step" : "steps"}`}</summary>
      <ol>{tools.map((t) => (
        <li key={t.id} className={t.ok === false ? "refused" : ""}>
          <b>{TOOL_LABELS[t.name] ?? t.name}</b> <code>{t.name}</code>{t.ms !== undefined && <span className="muted"> {t.ms} ms</span>}
          {t.summary && <div>{t.summary}</div>}
        </li>
      ))}</ol>
    </details>
  );
}

function PreviewCard({ preview, live, onYes, onChange }: { preview: Preview; live: boolean; onYes: () => void; onChange: () => void }) {
  return (
    <div className="preview">
      <h3>{preview.restaurant?.name}</h3>
      <ul>{preview.items.map((i, n) => <li key={n}><VegMark type={i.veg_type} /><span>{i.quantity} × {i.name}</span><span className="amount">₹{i.line_total}</span></li>)}</ul>
      <p className="sum"><span>To {preview.delivery_address}, about {preview.eta_minutes} min</span><b>₹{preview.total}</b></p>
      {live && <div className="actions"><button className="primary" onClick={onYes}>Yes, order</button><button className="quiet" onClick={onChange}>Change something</button></div>}
    </div>
  );
}

export function Chat({ messages, busy, suggestions, onSend }: { messages: Message[]; busy: boolean; suggestions: string[]; onSend: (text: string, spoken?: boolean) => void }) {
  const [draft, setDraft] = useState("");
  const [stopListening, setStopListening] = useState<(() => void) | null>(null);
  const [voiceProblem, setVoiceProblem] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => void end.current?.scrollIntoView({ block: "end" }), [messages]);

  const send = (text: string, spoken = false) => {
    if (!text.trim() || busy) return;
    setDraft("");
    onSend(text.trim(), spoken);
  };
  const toggleVoice = () => {
    if (stopListening) return stopListening();
    setVoiceProblem("");
    let heard = "";
    const stop = listenOnce((text) => setDraft((heard = text)), (problem) => {
      setStopListening(null);
      if (problem) setVoiceProblem(problem);
      else send(heard, true);
    });
    setStopListening(() => stop);
  };
  // Status updates may land after a preview, which can still be confirmed.
  const lastTurn = messages.findLastIndex((m) => m.role !== "update");

  return (
    <section className="chat" aria-label="Chat with Genie">
      <div className="messages" role="log">
        {!messages.length && <div className="empty"><h1>What are you in the mood for?</h1><p>Name a dish, a cuisine or a budget. English and Hinglish both work.</p></div>}
        {messages.map((m, i) => m.role === "user" ? <p key={i} className="bubble user">{m.text}</p>
          : m.role === "update" ? <p key={i} className="update">{m.text}</p>
          : (
            <div key={i} className="genie">
              <Trace tools={m.tools} streaming={m.streaming} />
              {(m.text || m.streaming) && <p className={`bubble ${m.failed ? "error" : ""}`}>{m.text.trim() || <span className="dots" aria-label="Genie is working"><i /><i /><i /></span>}</p>}
              {m.preview && <PreviewCard preview={m.preview} live={i === lastTurn && !busy} onYes={() => send("yes")} onChange={() => input.current?.focus()} />}
            </div>
          ))}
        <div ref={end} />
      </div>
      <div className="composer">
        {!busy && !draft && messages.length === 0 && <div className="chips">{suggestions.map((s) => <button key={s} className="chip-button" onClick={() => send(s)}>{s}</button>)}</div>}
        {voiceProblem && <p className="note" role="status">{voiceProblem}</p>}
        <form onSubmit={(e) => { e.preventDefault(); send(draft); }}>
          <input ref={input} value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={1000} placeholder={stopListening ? "Listening…" : "Kuch teekha under ₹300…"} aria-label="Message Genie" />
          {canListen && <button type="button" className={`mic ${stopListening ? "on" : ""}`} onClick={toggleVoice} disabled={busy} aria-label={stopListening ? "Stop listening" : "Speak your order"}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
          </button>}
          <button className="primary" disabled={busy || !draft.trim()}>Send</button>
        </form>
      </div>
    </section>
  );
}
