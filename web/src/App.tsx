import { useCallback, useEffect, useRef, useState } from "react";
import type { DisplayMessage } from "../../src/agent/types";
import type { User } from "../../src/domain/types";
import type { OrderView } from "../../src/services/orders";
import { api, listen, streamChat } from "./api";
import { Chat, type Message } from "./Chat";
import { ConnectDialog } from "./ConnectDialog";
import { ProfileForm } from "./ProfileForm";
import { Ticket, type CartState } from "./Ticket";
import { Dialog, Logo, STATUS_TEXT } from "./ui";
import { speak } from "./voice";
import { Welcome } from "./Welcome";

export function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  useEffect(() => void api<{ user: User }>("/me").then((r) => setUser(r.user), () => setUser(null)), []);
  if (user === undefined) return null;
  return user ? <Home key={user.id} user={user} setUser={setUser} /> : <Welcome onUser={setUser} />;
}

/** Ideas for the first message, by the time of day in India. */
function ideasFor(user: User, usual?: string) {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hourCycle: "h23" }).format(new Date()));
  const meal = hour >= 5 && hour < 11 ? "Idli or dosa for breakfast" : hour >= 11 && hour < 16 ? "A quick lunch in 30 minutes" : hour >= 16 && hour < 19 ? "Evening chaat, not too spicy" : hour < 23 && hour >= 19 ? "Dinner for two" : "A late night dessert";
  return [usual ? `My usual ${usual}` : meal, `Something spicy under ₹${user.budget ?? 300}`, ...(usual ? [meal] : ["Kuch halka khana hai"])];
}

function Home({ user, setUser }: { user: User; setUser: (user: User | null) => void }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [conversationId, setConversationId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [cart, setCart] = useState<CartState | null>(null);
  const [order, setOrder] = useState<OrderView | null>(null);
  const [usual, setUsual] = useState<string>();
  const [dialog, setDialog] = useState<"profile" | "connect" | null>(null);
  const [ticketOpen, setTicketOpen] = useState(false);
  const sending = useRef(false);

  const refreshCart = useCallback(() => void api<CartState>("/cart").then(setCart, () => {}), []);
  const refreshOrder = useCallback(async () => {
    const { orders, usuals } = await api<{ orders: { order_id: string }[]; usuals: { name: string }[] }>("/orders");
    setUsual(usuals[0]?.name);
    if (orders[0]) setOrder(await api<OrderView>(`/orders/${orders[0].order_id}`));
  }, []);

  useEffect(() => {
    refreshCart();
    refreshOrder().catch(() => {});
    api<{ conversation: { id: string; messages: DisplayMessage[] } | null }>("/chat/latest").then(({ conversation }) => {
      if (!conversation || sending.current) return;
      setConversationId(conversation.id);
      setMessages(conversation.messages.map((m) => (m.role === "user" ? m : { ...m, tools: m.tools.map((t, i) => ({ ...t, id: String(i) })) })));
    }, () => {});
    return listen((event) => {
      if (event.type === "cart_changed") {
        refreshCart();
        if (event.by !== "you") setMessages((now) => [...now, { role: "update", text: `${event.by} added a dish to your cart` }]);
      } else {
        refreshOrder().catch(() => {});
        setMessages((now) => [...now, { role: "update", text: `${STATUS_TEXT[event.status]}: ${event.restaurant}` }]);
      }
    }, () => { refreshCart(); refreshOrder().catch(() => {}); });
  }, [refreshCart, refreshOrder]);

  async function send(text: string, spoken = false) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setMessages((now) => [...now, { role: "user", text }, { role: "genie", text: "", tools: [], streaming: true }]);
    // Updates can arrive in between, so find the reply that is being written instead of taking the last message.
    const edit = (change: (m: Extract<Message, { role: "genie" }>) => Message) => setMessages((now) => now.map((m) => (m.role === "genie" && m.streaming ? change(m) : m)));
    let reply = "";
    try {
      await streamChat(text, conversationId, (event) => {
        if (event.type === "text") { reply += event.delta; edit((m) => ({ ...m, text: m.text + event.delta })); }
        if (event.type === "tool_start") edit((m) => ({ ...m, tools: [...m.tools, { id: event.id, name: event.name }] }));
        if (event.type === "tool_end") edit((m) => ({ ...m, tools: m.tools.map((t) => (t.id === event.id ? { ...t, ok: event.ok, summary: event.summary, ms: event.ms } : t)) }));
        if (event.type === "preview") edit((m) => ({ ...m, preview: event.preview }));
        if (event.type === "order") setOrder(event.order);
        if (event.type === "done") setConversationId(event.conversation_id);
        if (event.type === "error") edit((m) => ({ ...m, text: event.message, failed: true }));
      });
      if (spoken) speak(reply);
    } catch (e) {
      edit((m) => ({ ...m, text: (e as Error).message, failed: true }));
    } finally {
      edit((m) => ({ ...m, streaming: false }));
      sending.current = false;
      setBusy(false);
      refreshCart();
    }
  }

  async function logout() {
    await api("/auth/logout", {}).catch(() => {});
    setUser(null);
  }

  const count = cart?.cart.items.reduce((n, i) => n + i.quantity, 0) ?? 0;
  return (
    <div className={`home ${ticketOpen ? "ticket-open" : ""}`}>
      <header className="bar">
        <Logo />
        <span className="where">{user.address}, {user.city}</span>
        <nav>
          <button className="quiet" onClick={() => { setMessages([]); setConversationId(undefined); }} disabled={busy}>New chat</button>
          <button className="quiet" onClick={() => setDialog("connect")}>Connect</button>
          <button className="quiet" onClick={() => setDialog("profile")}>Profile</button>
          <button className="quiet" onClick={logout}>Log out</button>
        </nav>
      </header>
      <Chat messages={messages} busy={busy} suggestions={ideasFor(user, usual)} onSend={send} />
      <button className="ticket-toggle" aria-expanded={ticketOpen} onClick={() => setTicketOpen(!ticketOpen)}>{ticketOpen ? "Back to chat" : count ? `Cart: ${count} ${count === 1 ? "dish" : "dishes"}, ₹${cart!.cart.total}` : order ? "Cart and order" : "Cart is empty"}</button>
      <Ticket state={cart} order={order} onChanged={refreshCart} busy={busy} onCheckout={() => { setTicketOpen(false); void send("Preview my order"); }} />
      {dialog === "profile" && <Dialog title="Your profile" onClose={() => setDialog(null)}><ProfileForm user={user} onDone={(next) => { setUser(next); setDialog(null); refreshCart(); }} /></Dialog>}
      {dialog === "connect" && <ConnectDialog onClose={() => setDialog(null)} />}
    </div>
  );
}
