import { DatabaseSync } from "node:sqlite";
import { readFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

class Query {
  constructor(connection, sql, values = []) {
    this.connection = connection;
    this.sql = sql;
    this.values = values;
  }
  bind(...values) {
    return new Query(this.connection, this.sql, values);
  }
  async first(column) {
    const row = this.connection.prepare(this.sql).get(...this.values);
    if (!row) return null;
    if (column === undefined) return row;
    if (!Object.hasOwn(row, column)) throw new Error("Column missing");
    return row[column];
  }
  execute() {
    const stmt = this.connection.prepare(this.sql);
    let results = [],
      changes = 0,
      lastRowId = 0;
    if (stmt.columns().length) {
      const before = this.connection
        .prepare("SELECT total_changes() AS n")
        .get().n;
      results = stmt.all(...this.values);
      const after = this.connection
        .prepare(
          "SELECT total_changes() AS n, changes() AS changes, last_insert_rowid() AS id",
        )
        .get();
      changes = before === after.n ? 0 : after.changes;
      lastRowId = after.id;
    } else {
      const info = stmt.run(...this.values);
      changes = info.changes;
      lastRowId = info.lastInsertRowid;
    }
    return {
      success: true,
      results,
      meta: { changes: Number(changes), last_row_id: Number(lastRowId) },
    };
  }
  async run() {
    return this.execute();
  }
  async all() {
    return this.execute();
  }
}
export function createSqliteStore(path) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const sqlite = new DatabaseSync(path);
  sqlite.exec(
    "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;",
  );
  return {
    sqlite,
    prepare(sql) {
      return new Query(sqlite, sql);
    },
    async batch(statements) {
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const results = statements.map((q) => {
          if (q.connection !== sqlite)
            throw new Error("Statement belongs to another database");
          return q.execute();
        });
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
    close() {
      sqlite.close();
    },
  };
}
export function applyMigration(sqlite, name, sql) {
  sqlite.exec(
    "CREATE TABLE IF NOT EXISTS local_migrations(name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)",
  );
  sqlite.exec("BEGIN IMMEDIATE");
  try {
    if (
      !sqlite.prepare("SELECT 1 FROM local_migrations WHERE name=?").get(name)
    ) {
      sqlite.exec(sql);
      sqlite
        .prepare("INSERT INTO local_migrations VALUES(?,?)")
        .run(name, Date.now());
    }
    sqlite.exec("COMMIT");
  } catch (error) {
    sqlite.exec("ROLLBACK");
    throw error;
  }
}
export function migrationDefinitions(schemaPath) {
  return [
    ["001-game-schema", readFileSync(schemaPath, "utf8")],
    ["002-local-accounts", `
      CREATE TABLE local_credentials(user_id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        salt TEXT NOT NULL,password_hash TEXT NOT NULL);
      CREATE TABLE local_sessions(digest TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES local_credentials(user_id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL);
      CREATE INDEX local_session_expiration ON local_sessions(expires_at);`],
    ["003-spectator-links", readFileSync(
      new URL("../drizzle/0001_spectators.sql", import.meta.url), "utf8",
    )],
  ];
}
export function initializeDatabase(path, schemaPath) {
  const db = createSqliteStore(path);
  try {
    for (const [name, sql] of migrationDefinitions(schemaPath))
      applyMigration(db.sqlite, name, sql);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
