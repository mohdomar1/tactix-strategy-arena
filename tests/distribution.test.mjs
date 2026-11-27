import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import worker from "../dist/server/index.js";
import { initializeDatabase } from "../server/sqlite.mjs";
import { rankFor, tiers } from "../dist-lib/server/ranks.js";

test("rank thresholds and divisions include boundary scores", () => {
  for (const row of tiers) assert.equal(rankFor(row.min).tier, row.name);
  assert.deepEqual(rankFor(1100), { tier: "Silver", division: "III" });
  assert.deepEqual(rankFor(1299), { tier: "Silver", division: "I" });
  assert.deepEqual(rankFor(2400), { tier: "Legend", division: "" });
});
test("packaged hosted adapter serves the app and uses the supplied identity and DB binding", async (t) => {
  const db = initializeDatabase(
    ":memory:",
    new URL("../server/schema.sql", import.meta.url),
  );
  t.after(() => db.close());
  const call = (path, headers = {}) =>
    worker.fetch(new Request("https://arena.example" + path, { headers }), {
      DB: db,
    });
  assert.match(await (await call("/")).text(), /Strategy Arena/i);
  assert.equal((await call("/.env")).status, 404);
  assert.equal((await (await call("/auth/info")).json()).userId, null);
  assert.equal(
    (
      await (
        await call("/api/me", { "oai-authenticated-user-id": "fixture-user" })
      ).json()
    ).profile.rating,
    1000,
  );
  assert.equal((await call("/client/app.js")).status, 200);
  assert.equal(
    (await call("/icon-512.png")).headers.get("content-type"),
    "image/png",
  );
});
test("offline worker precaches public files, serves arena assets offline and bypasses accounts", async () => {
  const handlers = {},
    cache = new Map(),
    origin = "https://example.test";
  const storage = {
    open: async () => ({
      addAll: async (paths) => {
        for (const path of paths) {
          const response = await worker.fetch(new Request(origin + path), {});
          assert.equal(response.status, 200, path);
          cache.set(path, await response.text());
        }
      },
      match: async (path) => cache.get(path),
    }),
    keys: async () => [],
    delete: async () => true,
  };
  const code = await readFile(
    new URL("../dist/client/sw.js", import.meta.url),
    "utf8",
  );
  vm.runInNewContext(code, {
    self: {
      addEventListener: (type, fn) => (handlers[type] = fn),
      clients: { claim: async () => {} },
    },
    caches: storage,
    location: { origin },
    URL,
    fetch: () => {
      throw new Error("Offline");
    },
  });
  let pending;
  handlers.install({ waitUntil: (p) => (pending = p) });
  await pending;
  const asset = async (path, method = "GET") => {
    let response;
    handlers.fetch({
      request: new Request(origin + path, { method }),
      respondWith: (r) => (response = r),
    });
    return response;
  };
  assert.match(await asset("/"), /TACTIX/i);
  assert.ok((await asset("/shared/ai.js")).includes("chooseAction"));
  assert.ok((await asset("/client/bot-worker.js")).length);
  for (const path of [
    "/api/me",
    "/auth/info",
    "/api/training",
    "/api/replays/token",
    "/signin-with-chatgpt",
  ])
    assert.equal(await asset(path), undefined);
  assert.equal(await asset("/api/rooms", "POST"), undefined);
  assert.ok(
    JSON.parse(cache.get("/manifest.webmanifest")).icons.every((icon) =>
      cache.has(icon.src),
    ),
  );
});
