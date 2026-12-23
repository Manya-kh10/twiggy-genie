import type { Queryable } from "./client.js";

/** One statement per entry, so that every driver can run them. All are safe to run again. */
const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
    id text PRIMARY KEY,
    email text UNIQUE,
    password_hash text,
    name text NOT NULL,
    city text NOT NULL,
    address text NOT NULL,
    lat double precision NOT NULL,
    lng double precision NOT NULL,
    diet text NOT NULL CHECK (diet IN ('veg', 'eggetarian', 'nonveg', 'jain')),
    allergens text[] NOT NULL DEFAULT '{}',
    budget integer CHECK (budget > 0),
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS tokens (
    token_hash text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('session', 'mcp', 'eval')),
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS restaurants (
    id text PRIMARY KEY,
    name text NOT NULL,
    city text NOT NULL,
    cuisine text NOT NULL,
    description_untrusted text NOT NULL,
    lat double precision NOT NULL,
    lng double precision NOT NULL,
    rating double precision NOT NULL,
    open_hours text NOT NULL,
    is_open boolean NOT NULL,
    price_band integer NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS restaurants_city ON restaurants (city, cuisine)`,
  `CREATE TABLE IF NOT EXISTS dishes (
    id text PRIMARY KEY,
    restaurant_id text NOT NULL REFERENCES restaurants,
    name text NOT NULL,
    veg_type text NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
    jain_friendly boolean NOT NULL,
    spice_level integer NOT NULL,
    allergens text[] NOT NULL,
    price integer NOT NULL CHECK (price > 0),
    prep_minutes integer NOT NULL,
    rating double precision NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS dishes_restaurant ON dishes (restaurant_id)`,
  `CREATE TABLE IF NOT EXISTS carts (
    user_id text PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    restaurant_id text REFERENCES restaurants,
    extra_allergens text[] NOT NULL DEFAULT '{}',
    extra_diet text,
    max_total integer
  )`,
  `CREATE TABLE IF NOT EXISTS cart_items (
    user_id text NOT NULL REFERENCES carts ON DELETE CASCADE,
    dish_id text NOT NULL REFERENCES dishes,
    added_by text NOT NULL DEFAULT '',
    quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 50),
    PRIMARY KEY (user_id, dish_id, added_by)
  )`,
  `CREATE TABLE IF NOT EXISTS orders (
    id text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users ON DELETE CASCADE,
    restaurant_id text NOT NULL REFERENCES restaurants,
    status text NOT NULL,
    total integer NOT NULL,
    address text NOT NULL,
    eta_minutes integer NOT NULL,
    placed_at timestamptz NOT NULL DEFAULT now(),
    next_transition_at timestamptz
  )`,
  `CREATE INDEX IF NOT EXISTS orders_user ON orders (user_id, placed_at DESC)`,
  `CREATE INDEX IF NOT EXISTS orders_due ON orders (next_transition_at) WHERE next_transition_at IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS order_items (
    order_id text NOT NULL REFERENCES orders ON DELETE CASCADE,
    dish_id text NOT NULL REFERENCES dishes,
    name text NOT NULL,
    price integer NOT NULL,
    quantity integer NOT NULL,
    added_by text NOT NULL DEFAULT ''
  )`,
  `CREATE TABLE IF NOT EXISTS order_events (
    order_id text NOT NULL REFERENCES orders ON DELETE CASCADE,
    status text NOT NULL,
    at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (order_id, status)
  )`,
  `CREATE TABLE IF NOT EXISTS confirmations (
    id text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users ON DELETE CASCADE,
    cart_fingerprint text NOT NULL,
    total integer NOT NULL,
    step integer NOT NULL DEFAULT 1 CHECK (step IN (1, 2)),
    expires_at timestamptz NOT NULL,
    used_at timestamptz,
    order_id text REFERENCES orders
  )`,
  `CREATE TABLE IF NOT EXISTS conversations (
    id text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users ON DELETE CASCADE,
    messages jsonb NOT NULL DEFAULT '[]',
    state jsonb NOT NULL DEFAULT '{}',
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS group_links (
    code text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
  )`,
];

export async function migrate(db: Queryable) {
  for (const statement of STATEMENTS) await db.query(statement);
}
