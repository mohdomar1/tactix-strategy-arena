// Separate Node processes intentionally exercise a real database restart and
// release native database file handles before the parent test removes the file.
import assert from "node:assert/strict";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";
import { initializeTursoDatabase } from "../../server/turso.mjs";
import { createLocalApplication } from "../../server/local.mjs";

const [mode, filename, identityJson] = process.argv.slice(2);
assert.ok(mode === "seed" || mode === "verify");
assert.ok(filename);
const db = await initializeTursoDatabase({
  client: createClient({ url: pathToFileURL(filename).href }),
  schemaPath: new URL("../../server/schema.sql", import.meta.url),
});
let app;
try {
  app = await createLocalApplication({ database: db, databaseBackend: "sqlite", publicOrigin: "" });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  const base = "http://127.0.0.1:" + app.server.address().port;
  assert.equal(await db.prepare("SELECT count(*) AS n FROM local_migrations").first("n"), 3);
  const call = (path, method = "GET", data, cookie) => fetch(base + path, {
    method,
    headers: { Origin: base, "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const account = { username: "cloud_test", password: "cloud-local-test-password" };
  if (mode === "seed") {
    const registration = await call("/auth/register", "POST", account);
    assert.equal(registration.status, 201);
    const userId = (await registration.json()).userId;
    const cookie = registration.headers.get("set-cookie").split(";")[0];
    const training = await call("/api/training", "POST", { id: "lesson:opening" }, cookie);
    assert.equal(training.status, 200, await training.text());
    console.log(JSON.stringify({ userId, cookie }));
  } else {
    const { userId, cookie } = JSON.parse(identityJson);
    assert.equal((await (await call("/auth/info", "GET", undefined, cookie)).json()).userId, userId);
    assert.deepEqual((await (await call("/api/training", "GET", undefined, cookie)).json()).completed, ["lesson:opening"]);
    const login = await call("/auth/login", "POST", account, cookie);
    assert.equal(login.status, 200);
    const fresh = login.headers.get("set-cookie").split(";")[0];
    assert.equal((await (await call("/auth/info", "GET", undefined, cookie)).json()).userId, null);
    assert.equal((await call("/auth/logout", "POST", {}, fresh)).status, 200);
    assert.equal((await (await call("/auth/info", "GET", undefined, fresh)).json()).userId, null);
  }
} finally {
  if (app?.server.listening) {
    const done = once(app.server, "close");
    app.server.close();
    await done;
  } else {
    db.close();
  }
}
