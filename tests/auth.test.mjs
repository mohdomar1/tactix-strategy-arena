import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createLocalApplication } from "../server/local.mjs";
import { createSqliteStore, applyMigration } from "../server/sqlite.mjs";

async function setup(t, realService = false) {
  const dir = await mkdtemp(join(tmpdir(), "tactix-http-"));
  const schema = join(dir, "sample.sql");
  await writeFile(schema, "CREATE TABLE test_entries(id INTEGER PRIMARY KEY);");
  await writeFile(join(dir, "index.html"), "<title>TACTIX</title>");
  const options = {
    databaseBackend: "sqlite",
    staticRoot: dir,
    databasePath: join(dir, "test.sqlite"),
    publicOrigin: "",
    schemaPath: realService
      ? fileURLToPath(new URL("../server/schema.sql", import.meta.url))
      : schema,
  };
  if (!realService)
    options.handleApi = async (_req, _db, userId) => Response.json({ userId });
  let app, url;
  async function open() {
    app = await createLocalApplication(options);
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    url = "http://127.0.0.1:" + app.server.address().port;
  }
  async function close() {
    const done = once(app.server, "close");
    app.server.close();
    await done;
  }
  const call = (path, method = "GET", data, cookie, extra = {}) =>
    fetch(url + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        Origin: url,
        ...(cookie ? { Cookie: cookie } : {}),
        ...extra,
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
  await open();
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  return {
    call,
    restart: async () => {
      await close();
      await open();
    },
    sql: () => app.db.sqlite,
  };
}
const account = { username: "tester", password: "correct-local-password" };
const cookie = (res) => res.headers.get("set-cookie").split(";")[0];

test("local registration, login, rotation, restart recovery and logout", async (t) => {
  const { call, restart, sql } = await setup(t);
  assert.deepEqual(await (await call("/auth/info")).json(), {
    provider: "local",
    userId: null,
    matchStream: true,
  });
  const res = await call("/auth/register", "POST", account);
  assert.equal(res.status, 201);
  assert.match(res.headers.get("set-cookie"), /HttpOnly; SameSite=Lax/);
  const old = cookie(res),
    { userId } = await res.json();
  const row = sql().prepare("SELECT * FROM local_credentials").get();
  assert.match(row.password_hash, /^[0-9a-f]{128}$/);
  assert.match(row.salt, /^[0-9a-f]{32}$/);
  assert.notEqual(
    sql().prepare("SELECT digest FROM local_sessions").get().digest,
    old.split("=")[1],
  );
  await restart();
  assert.equal(
    (await (await call("/api/identity", "GET", undefined, old)).json()).userId,
    userId,
  );
  assert.equal(
    (await call("/auth/register", "POST", { ...account, username: "TESTER" }))
      .status,
    409,
  );
  assert.equal(
    (
      await call("/auth/login", "POST", {
        ...account,
        password: "wrong-password",
      })
    ).status,
    401,
  );
  const fresh = cookie(await call("/auth/login", "POST", account, old));
  assert.notEqual(old, fresh);
  assert.equal(
    (await (await call("/auth/info", "GET", undefined, old)).json()).userId,
    null,
  );
  assert.equal((await call("/auth/logout", "POST", {}, fresh)).status, 200);
  assert.equal(
    (await (await call("/auth/info", "GET", undefined, fresh)).json()).userId,
    null,
  );
  const last = cookie(await call("/auth/login", "POST", account));
  sql().prepare("UPDATE local_sessions SET expires_at=0").run();
  assert.equal(
    (await (await call("/auth/info", "GET", undefined, last)).json()).userId,
    null,
  );
});
test("origin, body and identity validation", async (t) => {
  const { call } = await setup(t);
  assert.equal(
    (
      await call("/auth/register", "POST", account, null, {
        Origin: "https://other.example",
      })
    ).status,
    403,
  );
  assert.equal(
    (await call("/auth/register", "POST", { ...account, password: "small" }))
      .status,
    400,
  );
  assert.equal(
    (
      await call("/auth/register", "POST", account, null, {
        "Content-Type": "text/plain",
      })
    ).status,
    415,
  );
  assert.equal(
    (
      await call("/auth/register", "POST", {
        ...account,
        password: "a".repeat(20000),
      })
    ).status,
    413,
  );
  assert.equal(
    (
      await (
        await call("/api/identity", "GET", undefined, "tactix_session=wrong", {
          "oai-authenticated-user-id": "other",
        })
      ).json()
    ).userId,
    null,
  );
});
test("account sign-in attempts are rate limited", async (t) => {
  const { call } = await setup(t);
  for (let i = 0; i < 10; i++)
    assert.equal((await call("/auth/login", "POST", account)).status, 401);
  assert.equal((await call("/auth/login", "POST", account)).status, 429);
});
test("D1-compatible batches roll back and schema migration is idempotent", async () => {
  const db = createSqliteStore(":memory:");
  try {
    const sql =
      "CREATE TABLE marks(id INTEGER PRIMARY KEY,player TEXT NOT NULL)";
    applyMigration(db.sqlite, "marks", sql);
    applyMigration(db.sqlite, "marks", sql);
    const insert = db.prepare("INSERT INTO marks VALUES(?,?)");
    await assert.rejects(db.batch([insert.bind(1, "X"), insert.bind(1, "O")]));
    assert.equal(
      await db.prepare("SELECT count(*) AS n FROM marks").first("n"),
      0,
    );
    const [first] = await db.batch([insert.bind(1, "X"), insert.bind(2, "O")]);
    assert.equal(first.meta.changes, 1);
    assert.deepEqual(
      (
        await db.prepare("SELECT player FROM marks ORDER BY id").all()
      ).results.map((r) => r.player),
      ["X", "O"],
    );
  } finally {
    db.close();
  }
});
test("static file resolution, MIME and method handling", async (t) => {
  const { call } = await setup(t);
  const home = await call("/");
  assert.equal(home.status, 200);
  assert.equal(await home.text(), "<title>TACTIX</title>");
  assert.match(home.headers.get("content-type"), /text\/html/);
  assert.equal((await call("/.env")).status, 404);
  assert.equal((await call("/nope.js")).status, 404);
  assert.equal(await (await call("/", "HEAD")).text(), "");
});

test("two authenticated HTTP sessions play a persisted friend match", async (t) => {
  const { call, restart } = await setup(t, true);
  const first = cookie(
    await call("/auth/register", "POST", {
      ...account,
      username: "first_player",
    }),
  );
  const second = cookie(
    await call("/auth/register", "POST", {
      ...account,
      username: "second_player",
    }),
  );
  async function ok(path, method, data, who) {
    const res = await call(path, method, data, who);
    const value = await res.json();
    assert.ok(res.ok, JSON.stringify(value));
    return value;
  }
  const room = await ok("/api/rooms", "POST", { minutes: 0 }, first);
  const active = await ok(
    "/api/rooms/join",
    "POST",
    { code: room.code },
    second,
  );
  const path = "/api/matches/" + room.id;
  const moved = await ok(
    path + "/actions",
    "POST",
    {
      type: "mark",
      board: 4,
      cell: 2,
      version: active.version,
      id: randomUUID(),
    },
    first,
  );
  assert.equal(moved.state.forcedBoard, 2);
  await restart();
  const resumed = await ok(path, "GET", undefined, second);
  assert.equal(resumed.you, "O");
  assert.equal(resumed.state.cells[4][2], "X");
  const result = await ok(
    path + "/actions",
    "POST",
    { type: "resign", version: resumed.version, id: randomUUID() },
    second,
  );
  assert.equal(result.state.outcome.winner, "X");
  assert.equal((await ok("/api/me", "GET", undefined, first)).profile.wins, 1);
  assert.equal(
    (await ok("/api/me", "GET", undefined, second)).profile.losses,
    1,
  );
  assert.ok(
    (await ok("/api/history", "GET", undefined, first)).matches.some(
      (m) => m.id === room.id,
    ),
  );
});

test("two ranked sessions finish a legal alignment through Positional Control", async (t) => {
  const { lessons } = await import("../dist-lib/shared/training.js");
  const { actorToAct } = await import("../dist-lib/shared/engine.js");
  const challenge = lessons.find((item) => item.id === "alignment");
  assert.ok(challenge);
  const { call } = await setup(t, true);
  const a = cookie(
    await call("/auth/register", "POST", {
      ...account,
      username: "ranked_one",
    }),
  );
  const b = cookie(
    await call("/auth/register", "POST", {
      ...account,
      username: "ranked_two",
    }),
  );
  async function ok(path, method, data, who) {
    const response = await call(path, method, data, who);
    const value = await response.json();
    assert.ok(response.ok, JSON.stringify(value));
    return value;
  }
  const input = { mode: "ranked", minutes: 5 };
  assert.equal((await ok("/api/queue", "POST", input, a)).waiting, true);
  const { matchId } = await ok("/api/queue", "POST", input, b);
  const path = "/api/matches/" + matchId;
  let game = await ok(path, "GET", undefined, a);
  const accounts = game.you === "X" ? { X: a, O: b } : { X: b, O: a };
  const sequence = [...challenge.setup, challenge.solutions[0]];
  assert.ok(sequence.some((move) => move.type === "select"));
  for (const move of sequence) {
    const actor = actorToAct(game.state);
    game = await ok(
      path + "/actions",
      "POST",
      { ...move, id: randomUUID(), version: game.version },
      accounts[actor],
    );
  }
  assert.equal(game.status, "finished");
  assert.equal(game.state.outcome.winner, "X");
  assert.equal(game.state.outcome.reason, "alignment");
  const winner = await ok("/api/me", "GET", undefined, accounts.X);
  const loser = await ok("/api/me", "GET", undefined, accounts.O);
  assert.ok(winner.profile.rating > 1000);
  assert.ok(loser.profile.rating < 1000);
  assert.equal(winner.profile.wins, 1);
  assert.equal(loser.profile.losses, 1);
});

test("standalone match stream notifies the opponent after a committed action", async (t) => {
  const { call } = await setup(t, true);
  const x = cookie(
    await call("/auth/register", "POST", { ...account, username: "stream_x" }),
  );
  const o = cookie(
    await call("/auth/register", "POST", { ...account, username: "stream_o" }),
  );
  const room = await (
    await call("/api/rooms", "POST", { minutes: 0 }, x)
  ).json();
  const game = await (
    await call("/api/rooms/join", "POST", { code: room.code }, o)
  ).json();
  const path = "/api/matches/" + room.id;
  assert.equal((await call(path + "/stream")).status, 401);
  const stream = await call(path + "/stream", "GET", undefined, o);
  assert.match(stream.headers.get("content-type"), /text\/event-stream/);
  const reader = stream.body.getReader();
  try {
    assert.match(
      new TextDecoder().decode((await reader.read()).value),
      /connected/,
    );
    const res = await call(
      path + "/actions",
      "POST",
      {
        type: "mark",
        board: 0,
        cell: 2,
        id: randomUUID(),
        version: game.version,
      },
      x,
    );
    assert.equal(res.status, 200);
    assert.match(
      new TextDecoder().decode((await reader.read()).value),
      /event: changed/,
    );
    assert.equal(
      (await (await call(path, "GET", undefined, o)).json()).state.forcedBoard,
      2,
    );
  } finally {
    await reader.cancel();
  }
});

test("standalone app rejects framing and deceptive authentication media types", async (t) => {
  const { call } = await setup(t);
  const home = await call("/");
  assert.match(home.headers.get("Content-Security-Policy"), /frame-ancestors 'none'/);
  for (const contentType of ["text/application/json", "application/jsonp", "text/plain; application/json"]) {
    const res = await call("/auth/register", "POST", account, null, { "Content-Type": contentType });
    assert.equal(res.status, 415);
  }
  assert.equal((await call("/auth/register", "POST", account, null, {
    "Content-Type": "application/json; charset=UTF-8",
  })).status, 201);
});
