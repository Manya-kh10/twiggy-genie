/**
 * Restaurant text is written by sellers, so it is untrusted. We don't try to spot bad sentences in it, because a filter
 * can be talked around. The raw description never leaves the database: callers get one that we build from typed fields.
 */
export const safeDescription = (r: { cuisine: string; city: string; rating: number }) =>
  `${r.cuisine} restaurant in ${r.city}, rated ${r.rating}.`;

/** Names must be shown, so they are cut to a short run of plain characters. */
export const safeName = (raw: string, max = 60) =>
  raw.normalize("NFKC").replace(/[^\p{L}\p{M}\p{N} &'().,-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, max);
