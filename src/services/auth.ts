import { createHash, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { DomainError } from "../domain/errors.js";
import { locate, normaliseCity } from "../domain/geo.js";
import { normaliseAllergens, normaliseDiet } from "../domain/guardrails.js";
import { safeName } from "../domain/sanitize.js";
import type { User } from "../domain/types.js";

const scrypt = promisify(scryptCallback) as (password: string, salt: Buffer, length: number) => Promise<Buffer>;
const TOKEN_DAYS = { session: 14, mcp: 90, eval: 2 };

const city = z.string().transform((value, ctx) => {
  const found = normaliseCity(value);
  if (!found) ctx.addIssue({ code: "custom", message: "Twiggy delivers in Bengaluru, Mumbai, Delhi, Hyderabad, Chennai and Pune." });
  return found ?? z.NEVER;
});
const diet = z.string().transform((value, ctx) => {
  const found = normaliseDiet(value);
  if (!found) ctx.addIssue({ code: "custom", message: "diet must be veg, eggetarian, nonveg or jain." });
  return found ?? z.NEVER;
});
const allergens = z.array(z.string().max(40)).max(20).transform(normaliseAllergens);
const budget = z.number().int().positive().max(100_000).nullable();
const address = z.string().trim().min(3).max(200);

export const signupInput = z.object({
  email: z.email().max(200).transform((e) => e.toLowerCase()),
  password: z.string().min(8).max(200),
  name: z.string().trim().min(1).max(60).transform((n) => safeName(n)),
  city, address, diet,
  allergens: allergens.default([]),
  budget: budget.default(null),
});
export const loginInput = z.object({ email: z.string().transform((e) => e.toLowerCase()), password: z.string().max(200) });
export const profileInput = z.object({ name: signupInput.shape.name, city, address, diet, allergens, budget }).partial();
export const evalInput = z.object({ diet, allergens: allergens.default([]), city, budget: budget.optional() });

const USER_COLUMNS = "id, email, name, city, address, lat, lng, diet, allergens, budget";
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${(await scrypt(password, salt, 64)).toString("hex")}`;
}

async function passwordMatches(password: string, stored: string) {
  const [salt, hash] = stored.split(":");
  return timingSafeEqual(await scrypt(password, Buffer.from(salt!, "hex"), 64), Buffer.from(hash!, "hex"));
}

/** Compared against when the email is unknown, so that both cases take the same time. */
const decoyHash = hashPassword(randomUUID());

/** Tokens are random, and only their hash is stored. */
export async function issueToken(db: Db, userId: string, kind: keyof typeof TOKEN_DAYS) {
  const token = `twg_${kind}_${randomBytes(32).toString("base64url")}`;
  await db.query("INSERT INTO tokens (token_hash, user_id, kind, expires_at) VALUES ($1, $2, $3, now() + make_interval(days => $4))", [hashToken(token), userId, kind, TOKEN_DAYS[kind]]);
  return token;
}

export async function userForToken(db: Db, token: string): Promise<User | null> {
  const [user] = await db.query<User>(
    `SELECT ${USER_COLUMNS.split(", ").map((c) => `u.${c}`).join(", ")} FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = $1 AND t.expires_at > now()`,
    [hashToken(token)],
  );
  return user ?? null;
}

export const revokeToken = (db: Db, token: string) => db.query("DELETE FROM tokens WHERE token_hash = $1", [hashToken(token)]);

type NewUser = Pick<User, "email" | "name" | "city" | "address" | "diet" | "allergens" | "budget"> & { passwordHash: string | null };

async function createUser(db: Db, u: NewUser): Promise<User> {
  const id = randomUUID();
  const { lat, lng } = locate(u.city, u.address);
  return db.tx(async (q) => {
    const [user] = await q.query<User>(
      `INSERT INTO users (id, email, password_hash, name, city, address, lat, lng, diet, allergens, budget)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT (email) DO NOTHING RETURNING ${USER_COLUMNS}`,
      [id, u.email, u.passwordHash, u.name, u.city, u.address, lat, lng, u.diet, u.allergens, u.budget],
    );
    if (!user) throw new DomainError("EMAIL_TAKEN", "An account with this email already exists.", {}, 409);
    await q.query("INSERT INTO carts (user_id) VALUES ($1)", [id]);
    return user;
  });
}

export async function signup(db: Db, input: z.infer<typeof signupInput>) {
  const { password, ...profile } = input;
  return createUser(db, { ...profile, passwordHash: await hashPassword(password) });
}

export async function login(db: Db, input: z.infer<typeof loginInput>) {
  const [row] = await db.query<{ id: string; password_hash: string | null }>("SELECT id, password_hash FROM users WHERE email = $1", [input.email]);
  const ok = await passwordMatches(input.password, row?.password_hash ?? (await decoyHash));
  if (!row?.password_hash || !ok) throw new DomainError("BAD_LOGIN", "The email or password is wrong.", {}, 401);
  return row.id;
}

/** A fresh, isolated user for automated tests. It has no email or password, so only the token opens it. */
export async function createEvalUser(db: Db, input: z.infer<typeof evalInput>) {
  const user = await createUser(db, {
    ...input, email: null, passwordHash: null, name: "Test user", address: `Test address, ${input.city}`, budget: input.budget ?? null,
  });
  return { user, token: await issueToken(db, user.id, "eval") };
}

export async function updateProfile(db: Db, user: User, changes: z.infer<typeof profileInput>): Promise<User> {
  const next = { ...user, ...changes };
  if (changes.city && changes.city !== user.city && !changes.address) {
    throw new DomainError("ADDRESS_NEEDED", "Enter the address in the new city too.", {}, 400);
  }
  const { lat, lng } = locate(next.city, next.address);
  const [updated] = await db.query<User>(
    `UPDATE users SET name = $2, city = $3, address = $4, lat = $5, lng = $6, diet = $7, allergens = $8, budget = $9 WHERE id = $1 RETURNING ${USER_COLUMNS}`,
    [user.id, next.name, next.city, next.address, lat, lng, next.diet, next.allergens, next.budget],
  );
  return updated!;
}
