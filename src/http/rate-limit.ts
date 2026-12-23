import type { NextFunction, Request, Response } from "express";

/** A fixed window per address, in memory. Enough for one instance. */
export function rateLimit(max: number, windowMs: number) {
  const seen = new Map<string, { count: number; until: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    if (seen.size > 10_000) for (const [key, entry] of seen) if (entry.until < now) seen.delete(key);
    const key = req.ip ?? "";
    const entry = seen.get(key);
    if (!entry || entry.until < now) seen.set(key, { count: 1, until: now + windowMs });
    else if (++entry.count > max) return void res.status(429).json({ error: { code: "TOO_MANY_REQUESTS", message: "Too many attempts. Try again in a minute." } });
    next();
  };
}
