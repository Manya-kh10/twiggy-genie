import { existsSync } from "node:fs";
import express, { type NextFunction, type Request, type Response } from "express";
import { z, ZodError } from "zod";
import { latestConversation, runTurn } from "../agent/agent.js";
import { config } from "../config.js";
import type { Db } from "../db/client.js";
import { DomainError } from "../domain/errors.js";
import { CITIES } from "../domain/geo.js";
import { safeName } from "../domain/sanitize.js";
import type { User } from "../domain/types.js";
import { mcpHandler } from "../mcp/http.js";
import { createEvalUser, evalInput, issueToken, login, loginInput, profileInput, revokeToken, signup, signupInput, updateProfile, userForToken } from "../services/auth.js";
import { addToCart, cartContributors, updateCartItem, viewCart } from "../services/cart.js";
import { getMenu, searchInput, searchRestaurants } from "../services/catalog.js";
import { subscribe } from "../services/events.js";
import { addToGroup, createGroupLink, viewGroup } from "../services/group.js";
import { cancelOrder, listOrders, placeOrder, previewOrder, trackOrder, usualOrders } from "../services/orders.js";
import { rateLimit } from "./rate-limit.js";

interface Session { user: User; token: string }
type Handler = (req: Request, res: Response) => unknown;
type PrivateHandler = (session: Session, req: Request, res: Response) => unknown;

const COOKIE = "twiggy_session";
const quantity = z.number().int().min(1).max(50).default(1);
const cartLimits = { avoid_allergens: z.array(z.string().max(40)).max(20).optional(), diet: z.string().max(20).optional(), max_total: z.number().int().min(0).optional() };

const chatInput = z.object({ message: z.string().trim().min(1).max(1000), conversation_id: z.string().max(60).optional(), planner: z.enum(["llm", "rules"]).optional() });

function readToken(req: Request) {
  const bearer = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? "")?.[1];
  return bearer ?? new RegExp(`(?:^|; )${COOKIE}=([^;]+)`).exec(req.headers.cookie ?? "")?.[1];
}

function openStream(res: Response) {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  return (event: unknown) => void (res.writableEnded || res.write(`data: ${JSON.stringify(event)}\n\n`));
}

export function createApp(db: Db, mcpUrl: () => string) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; frame-ancestors 'none'");
    next();
  });
  // JSON only: a form on another site can't send this content type without a CORS check, which protects the cookie.
  app.use(express.json({ limit: "100kb" }));

  const open = (handler: Handler) => async (req: Request, res: Response) => {
    const result = await handler(req, res);
    if (!res.headersSent) res.json(result ?? { ok: true });
  };
  const own = (handler: PrivateHandler) =>
    open(async (req, res) => {
      const token = readToken(req);
      const user = token ? await userForToken(db, token) : null;
      if (!user) throw new DomainError("UNAUTHORISED", "Log in first.", {}, 401);
      return handler({ user, token: token! }, req, res);
    });
  const startSession = async (res: Response, userId: string) => {
    const token = await issueToken(db, userId, "session");
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: "lax", secure: config.cookieSecure, maxAge: 14 * 864e5, path: "/" });
  };

  app.all("/mcp", mcpHandler(db));
  app.get("/api/health", open(async () => {
    await db.query("SELECT 1");
    return { ok: true, planner: config.llm.apiKey ? "llm" : "rules" };
  }));
  app.get("/api/places", open(() => Object.fromEntries(Object.entries(CITIES).map(([city, c]) => [city, Object.keys(c.areas)]))));

  // Accounts
  const authLimit = rateLimit(20, 60_000);
  app.post("/api/auth/signup", authLimit, open(async (req, res) => {
    const user = await signup(db, signupInput.parse(req.body));
    await startSession(res, user.id);
    return { user };
  }));
  app.post("/api/auth/login", authLimit, open(async (req, res) => startSession(res, await login(db, loginInput.parse(req.body)))));
  app.post("/api/auth/logout", own(async ({ token }, _req, res) => {
    await revokeToken(db, token);
    res.clearCookie(COOKIE, { path: "/" });
  }));
  app.post("/api/eval/token", rateLimit(300, 60_000), open(async (req) => {
    const { user, token } = await createEvalUser(db, evalInput.parse(req.body));
    return { token, user_id: user.id, mcp_url: `${req.protocol}://${req.get("host")}/mcp` };
  }));
  app.get("/api/me", own(({ user }) => ({ user })));
  app.patch("/api/me", own(async ({ user }, req) => ({ user: await updateProfile(db, user, profileInput.parse(req.body)) })));
  app.post("/api/mcp-token", own(async ({ user }) => ({ token: await issueToken(db, user.id, "mcp") })));

  // Commerce
  app.post("/api/restaurants/search", own(({ user }, req) => searchRestaurants(db, user, searchInput.parse(req.body ?? {}))));
  app.get("/api/restaurants/:id/menu", own(({ user }, req) => getMenu(db, user, String(req.params.id))));
  app.get("/api/cart", own(async ({ user }) => ({ cart: await viewCart(db, user), contributors: await cartContributors(db, user) })));
  app.post("/api/cart/items", own(({ user }, req) => addToCart(db, user, z.object({ dish_id: z.string().max(20), quantity, replace_cart: z.boolean().optional(), replace_dish_id: z.string().max(20).optional(), ...cartLimits }).parse(req.body))));
  app.patch("/api/cart/items/:dishId", own(({ user }, req) =>
    updateCartItem(db, user, { dish_id: String(req.params.dishId), ...z.object({ quantity: z.number().int().min(0).max(50), ...cartLimits }).parse(req.body) })));
  app.post("/api/orders/preview", own(({ user }) => previewOrder(db, user)));
  app.post("/api/orders", own(({ user }, req) => placeOrder(db, user, z.object({ confirmation_id: z.string().max(100) }).parse(req.body).confirmation_id)));
  app.get("/api/orders", own(async ({ user }) => ({ orders: await listOrders(db, user), ...(await usualOrders(db, user)) })));
  app.get("/api/orders/:id", own(({ user }, req) => trackOrder(db, user, String(req.params.id))));
  app.post("/api/orders/:id/cancel", own(({ user }, req) => cancelOrder(db, user, String(req.params.id))));

  // Group orders. The code in the link is the only credential a guest has.
  app.post("/api/group", own(({ user }) => createGroupLink(db, user)));
  app.get("/api/group/:code", open((req) => viewGroup(db, String(req.params.code))));
  app.post("/api/group/:code/items", rateLimit(30, 60_000), open((req) => {
    const input = z.object({ name: z.string().transform((n) => safeName(n, 24)).pipe(z.string().min(1)), dish_id: z.string().max(20), quantity }).parse(req.body);
    return addToGroup(db, String(req.params.code), input.name, input.dish_id, input.quantity);
  }));

  // Genie
  const busy = new Set<string>();
  app.post("/api/chat", own(async ({ user, token }, req, res) => {
    const input = chatInput.parse(req.body);
    if (busy.has(user.id)) throw new DomainError("BUSY", "Genie is still answering your last message.", {}, 409);
    busy.add(user.id);
    const send = openStream(res);
    try {
      await runTurn({ db, user, token, mcpUrl: mcpUrl(), message: input.message, conversationId: input.conversation_id, planner: input.planner, emit: send });
    } catch (error) {
      console.error("chat:", error);
      send({ type: "error", message: "Something went wrong. Nothing was ordered. Please try again." });
    } finally {
      busy.delete(user.id);
      res.end();
    }
  }));
  app.get("/api/chat/latest", own(async ({ user }) => ({ conversation: await latestConversation(db, user) })));
  app.get("/api/events", own(({ user }, req, res) => {
    const send = openStream(res);
    res.write(": connected\n\n");
    const stop = subscribe(user.id, send);
    const heartbeat = setInterval(() => res.write(": ping\n\n"), 25_000);
    req.on("close", () => {
      stop();
      clearInterval(heartbeat);
    });
  }));

  app.use("/api", open(() => {
    throw new DomainError("NOT_FOUND", "There is no such endpoint.", {}, 404);
  }));
  if (existsSync(config.webDir)) {
    app.use(express.static(config.webDir));
    app.get("/{*path}", (_req, res) => res.sendFile("index.html", { root: config.webDir }));
  }

  app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(error);
    if (error instanceof DomainError) return void res.status(error.httpStatus).json({ error: { code: error.code, message: error.message, ...error.details } });
    if (error instanceof ZodError) {
      const message = error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join(" ");
      return void res.status(400).json({ error: { code: "INVALID_INPUT", message } });
    }
    const status = (error as { status?: number }).status;
    if (status && status < 500) return void res.status(status).json({ error: { code: "BAD_REQUEST", message: "The request could not be read." } });
    console.error(error);
    res.status(500).json({ error: { code: "INTERNAL", message: "Something went wrong on our side." } });
  });
  return app;
}
