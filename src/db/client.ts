import { mkdirSync } from "node:fs";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";

export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}
export interface Db extends Queryable {
  tx<T>(work: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

function connectPostgres(url: string): Db {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  pool.on("error", (error) => console.error("postgres:", error.message));
  pool.on("connect", (client) => client.on("error", () => { }));
  const wrap = (c: pg.Pool | pg.PoolClient): Queryable => ({
    query: async <T>(sql: string, params: unknown[] = []) => (await c.query(sql, params)).rows as T[],
  });
  return {
    ...wrap(pool),
    async tx(work) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await work(wrap(client));
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => { });
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

async function connectEmbedded(dir: string): Promise<Db> {
  if (dir !== "memory") mkdirSync(dir, { recursive: true });
  const lite = await PGlite.create(dir === "memory" ? undefined : dir);
  const wrap = (c: Pick<PGlite, "query">): Queryable => ({
    query: async <T>(sql: string, params: unknown[] = []) => (await c.query<T>(sql, params)).rows,
  });
  return {
    ...wrap(lite),
    tx: (work) => lite.transaction((t) => work(wrap(t as unknown as Pick<PGlite, "query">))),
    close: () => lite.close(),
  };
}

export const connect = (databaseUrl: string, pgliteDir: string): Promise<Db> =>
  databaseUrl ? Promise.resolve(connectPostgres(databaseUrl)) : connectEmbedded(pgliteDir);
