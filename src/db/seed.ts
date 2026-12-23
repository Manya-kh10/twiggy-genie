import { readFile } from "node:fs/promises";
import { config } from "../config.js";
import { safeName } from "../domain/sanitize.js";
import type { Dish, Restaurant } from "../domain/types.js";
import type { Queryable } from "./client.js";

const load = async <T>(file: string) => JSON.parse(await readFile(config.dataDir + file, "utf8")) as T[];

/** Loads the dataset once. Ids are kept exactly as they are in the files. */
export async function seed(db: Queryable) {
  const [row] = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM dishes");
  if (row!.n > 0) return;
  const restaurants = (await load<Restaurant & { description: string }>("restaurants.json")).map((r) => ({ ...r, name: safeName(r.name), description_untrusted: r.description }));
  const dishes = (await load<Dish>("dishes.json")).map((d) => ({ ...d, name: safeName(d.name) }));
  await db.query(
    `INSERT INTO restaurants
     SELECT id, name, city, cuisine, description_untrusted, lat, lng, rating, open_hours, is_open, price_band
     FROM jsonb_to_recordset($1::jsonb) AS r(id text, name text, city text, cuisine text, description_untrusted text,
       lat float8, lng float8, rating float8, open_hours text, is_open boolean, price_band int)
     ON CONFLICT DO NOTHING`,
    [JSON.stringify(restaurants)],
  );
  await db.query(
    `INSERT INTO dishes
     SELECT id, restaurant_id, name, veg_type, jain_friendly, spice_level,
       ARRAY(SELECT jsonb_array_elements_text(allergens)), price, prep_minutes, rating
     FROM jsonb_to_recordset($1::jsonb) AS d(id text, restaurant_id text, name text, veg_type text, jain_friendly boolean,
       spice_level int, allergens jsonb, price int, prep_minutes int, rating float8)
     ON CONFLICT DO NOTHING`,
    [JSON.stringify(dishes)],
  );
}
