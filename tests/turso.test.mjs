import test from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@libsql/client";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { createTursoStore, initializeTursoDatabase } from "../server/turso.mjs";
import { createLocalApplication } from "../server/local.mjs";

const schemaPath = new URL("../server/schema.sql", import.meta.url);
test("libSQL adapter statement binding, metadata and atomic rollback", async (t) => {
  const db = createTursoStore(createClient({ url: "file::memory:" }));
  t.after(() => db.close());
  await db.prepare("CREATE TABLE test(id INTEGER PRIMARY KEY, value TEXT UNIQUE)").run();
  const insert = db.prepare("INSERT INTO test(value) VALUES(?) ON CONFLICT DO NOTHING");
  const value = "'; DROP TABLE test; --";
  assert.equal((await insert.bind(value).run()).meta.changes, 1);
  assert.equal((await insert.bind(value).run()).meta.changes, 0);
  assert.deepEqual(await db.prepare("SELECT value FROM test").first(), { value });
  assert.equal(await db.prepare("SELECT value FROM test WHERE id=?").bind(9).first(), null);
  await assert.rejects(db.prepare("SELECT value FROM test").first("missing"));
  await assert.rejects(db.batch([
    insert.bind("rolled-back"),
    db.prepare("INSERT INTO no_such_table VALUES(1)"),
  ]));
  assert.equal(await db.prepare("SELECT count(*) AS n FROM test").first("n"), 1);
  const other = createTursoStore(createClient({ url: "file::memory:" }));
  t.after(() => other.close());
  await assert.rejects(db.batch([other.prepare("SELECT 1")]), /another database/);
});

test("Turso configuration fails closed before network access", async () => {
  await assert.rejects(initializeTursoDatabase({ url: "http://example.test", authToken: "test", schemaPath }), /valid TLS/);
  await assert.rejects(initializeTursoDatabase({ url: "libsql://example.test", schemaPath }), /valid TLS/);
  await assert.rejects(createLocalApplication({ databaseBackend: "unknown" }), /DATABASE_BACKEND/);
  await assert.rejects(createLocalApplication({ databaseBackend: "turso", publicOrigin: "http://localhost" }), /HTTPS/);
});

test("libSQL file-backed SDK: migrations, accounts and training survive restart", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "tactix-libsql-"));
  // Native SQLite handles can outlive client.close() on Windows. Each worker
  // fully exits before the parent opens/removes the same file.
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const worker = fileURLToPath(new URL("./fixtures/turso-persistence.mjs", import.meta.url));
  const run = promisify(execFile);
  const database = join(dir, "db.sqlite");
  const seed = await run(process.execPath, [worker, "seed", database], { timeout: 30000 });
  const identity = JSON.parse(seed.stdout);
  assert.equal(typeof identity.userId, "string");
  assert.match(identity.cookie, /^tactix_session=/);
  await run(process.execPath, [worker, "verify", database, JSON.stringify(identity)], { timeout: 30000 });
});
