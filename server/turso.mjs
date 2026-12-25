import { createClient } from "@libsql/client";
import { migrationDefinitions } from "./sqlite.mjs";

class Query {
  constructor(client, sql, args = []) {
    this.client = client;
    this.statement = { sql, args };
  }
  bind(...args) {
    return new Query(this.client, this.statement.sql, args);
  }
  async first(column) {
    const { results } = await this.all();
    const row = results[0];
    if (!row) return null;
    if (column === undefined) return row;
    if (!Object.hasOwn(row, column)) throw new Error("Column missing");
    return row[column];
  }
  async all() {
    return normalize(await this.client.execute(this.statement));
  }
  async run() {
    return this.all();
  }
}
function normalize(result) {
  return {
    success: true,
    results: result.rows.map((row) =>
      Object.fromEntries(result.columns.map((column) => [column, row[column]])),
    ),
    meta: {
      changes: Number(result.rowsAffected),
      last_row_id: Number(result.lastInsertRowid ?? 0n),
    },
  };
}
export function createTursoStore(client) {
  return {
    prepare(sql) {
      return new Query(client, sql);
    },
    async batch(statements) {
      if (statements.some((q) => q.client !== client))
        throw new Error("Statement belongs to another database");
      if (!statements.length) return [];
      return (await client.batch(statements.map((q) => q.statement), "write")).map(normalize);
    },
    close() {
      client.close();
    },
  };
}
export async function initializeTursoDatabase({ url, authToken, schemaPath, client }) {
  if (!client) {
    let parsed;
    try { parsed = new URL(url); } catch { /* Invalid or missing URL. */ }
    if (!parsed || !["libsql:", "https:"].includes(parsed.protocol) ||
        parsed.username || parsed.password || parsed.search || parsed.hash ||
        !parsed.hostname || typeof authToken !== "string" || !authToken.trim())
      throw new Error("Turso requires a valid TLS database URL and TURSO_AUTH_TOKEN");
    // HTTPS avoids persistent database WebSocket connections during idle periods.
    client = createClient({ url: parsed.href.replace(/^libsql:/, "https:"), authToken });
  }
  try {
    await client.execute("CREATE TABLE IF NOT EXISTS local_migrations(name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)");
    for (const [name, sql] of migrationDefinitions(schemaPath)) {
      const tx = await client.transaction("write");
      try {
        const result = await tx.execute({ sql: "SELECT 1 FROM local_migrations WHERE name=?", args: [name] });
        if (!result.rows.length) {
          // Controlled project migration files contain plain DDL statements.
          await tx.executeMultiple(sql);
          await tx.execute({ sql: "INSERT INTO local_migrations VALUES(?,?)", args: [name, Date.now()] });
        }
        await tx.commit();
      } finally {
        tx.close();
      }
    }
    return createTursoStore(client);
  } catch {
    client.close();
    // Do not include SDK errors that may expose connection details.
    throw new Error("Turso initialization failed; check connectivity, credentials and migrations");
  }
}
