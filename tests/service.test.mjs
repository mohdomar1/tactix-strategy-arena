import { test as nodeTest } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createSqliteStore } from "../server/sqlite.mjs";
import { createClient } from "@libsql/client";
import { initializeTursoDatabase } from "../server/turso.mjs";
import { handleApi } from "../dist-lib/server/service.js";

function test(name, fn) {
  nodeTest(name, fn);
  nodeTest("libSQL: " + name, fn);
}
async function fixture(t) {
  const schemaPath = new URL("../server/schema.sql", import.meta.url);
  const db = t.name.startsWith("libSQL: ")
    ? await initializeTursoDatabase({ client: createClient({ url: "file::memory:" }), schemaPath })
    : createSqliteStore(":memory:");
  if (db.sqlite) db.sqlite.exec(readFileSync(schemaPath, "utf8"));
  t.after(() => db.close());
  async function call(
  user,
  path,
  method = "GET",
  b,
  expected = 200,
  extraHeaders = {},
) {
  const headers = {
    ...(b ? { "Content-Type": "application/json" } : {}),
    ...extraHeaders,
  };
    const response = await handleApi(
      new Request("https://arena.test/api" + path, {
        method,
        headers,
        body: b ? JSON.stringify(b) : undefined,
      }),
      db,
      user,
    );
    const data = await response.json();
    assert.equal(
      response.status,
      expected,
      path + " " + JSON.stringify(data).slice(0, 180),
    );
    return data;
  }
  async function match(minutes = 5) {
    const room = await call("a", "/rooms", "POST", { minutes }, 201);
    return call("b", "/rooms/join", "POST", { code: room.code });
  }
  const play = (user, m, type, extras = {}, status = 200) =>
    call(
      user,
      "/matches/" + m.id + "/actions",
      "POST",
      { type, id: crypto.randomUUID(), version: m.version, ...extras },
      status,
    );
  return { db, call, match, play };
}

test("account identity, authorization, profile preference merge and training progress", async (t) => {
  const { call } = await fixture(t);
  assert.equal((await call(null, "/me")).profile, null);
  await call(null, "/rooms", "POST", { minutes: 3 }, 401);
  const p = (await call("a", "/me")).profile;
  assert.notEqual(p.id, "a");
  assert.equal(p.rating, 1000);
  await call("a", "/me", "PATCH", { id: "b", name: "No" }, 400);
  await call("a", "/me", "PATCH", { rating: 2400 }, 400);
  await call("a", "/me", "PATCH", {
    name: "Player Blue",
    preferences: { sound: true },
  });
  const q = (
    await call("a", "/me", "PATCH", { preferences: { motion: false } })
  ).profile;
  assert.deepEqual(q.preferences, { sound: true, motion: false });
  assert.equal(q.name, "Player Blue");
  assert.notEqual((await call("b", "/me")).profile.name, q.name);
  await call("a", "/training", "POST", { id: "control-1" });
  assert.deepEqual((await call("a", "/training")).completed, ["control-1"]);
  assert.deepEqual((await call("b", "/training")).completed, []);
});
test("private join, nonmember, forged outcome, wrong seat, stale and concurrent marks", async (t) => {
  const { call, match, play } = await fixture(t);
  const m = await match();
  await call("c", "/rooms/join", "POST", { code: m.code }, 409);
  await call("c", "/matches/" + m.id, "GET", null, 404);
  await call("a", "/rooms/join", "POST", { code: "RANDOM" }, 400);
  await play("b", m, "mark", { board: 1, cell: 4 }, 422);
  await play("a", m, "mark", { board: 1, cell: 4, outcome: "X" }, 400);
  const body = {
    type: "mark",
    board: 0,
    cell: 1,
    version: m.version,
    id: "repeat-action-001",
  };
  const path = "/matches/" + m.id + "/actions";
  const [first, dup] = await Promise.all([
    call("a", path, "POST", body),
    call("a", path, "POST", body),
  ]);
  assert.equal(first.version, dup.version);
  assert.equal(dup.events.filter((x) => x.type === "mark").length, 1);
  await call("a", path, "POST", { ...body, cell: 3 }, 409);
  await play("b", m, "mark", { board: 1, cell: 4 }, 409);
  await play("b", dup, "mark", { board: 0, cell: 1 }, 422);
  const make = (cell) =>
    handleApi(
      new Request("https://arena.test/api" + path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "mark",
          board: 1,
          cell,
          version: dup.version,
          id: crypto.randomUUID(),
        }),
      }),
      t.db,
      "b",
    );
  // Distinct intents competing for the same revision can only append one move.
  const choose = (cell) =>
    call("b", path, "POST", {
      type: "mark",
      board: 1,
      cell,
      version: dup.version,
      id: crypto.randomUUID(),
    });
  const results = await Promise.allSettled([choose(3), choose(4)]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const final = await call("b", "/matches/" + m.id);
  assert.equal(final.events.filter((e) => e.type === "mark").length, 2);
});
test("positional control belongs to the board owner and clocks use that actor", async (t) => {
  const { call, match, play } = await fixture(t);
  let n = Date.now();
  const original = Date.now;
  Date.now = () => n;
  t.after(() => (Date.now = original));
  let m = await match(3);
  // X claims board 0 with [0,1,2], then O sends X to it from board 2.
  for (const [player, board, cell] of [
    ["a", 0, 0],
    ["b", 0, 3],
    ["a", 3, 4],
    ["b", 4, 0],
    ["a", 0, 1],
    ["b", 1, 0],
    ["a", 0, 2],
    ["b", 2, 0],
  ]) {
    n += 1000;
    m = await play(player, m, "mark", { board, cell });
  }
  assert.equal(m.state.controller, "X");
  assert.equal(m.clocks.running, "X");
  assert.equal(m.state.nextMarkPlayer, "X");
  await play("b", m, "select", { board: 4 }, 422);
  await play("a", m, "select", { board: 0 }, 422);
  n += 2000;
  m = await play("a", m, "select", { board: 1 });
  assert.equal(m.clocks.running, "X");
  n += 1000;
  m = await play("a", m, "mark", { board: 1, cell: 2 });
  assert.equal(m.state.forcedBoard, 2);
  assert.equal(m.clocks.running, "O");
  // Find a legal trajectory where the controller is not the next mark player.
  n += 1000;
  m = await play("b", m, "mark", { board: 2, cell: 3 });
  n += 1000;
  m = await play("a", m, "mark", { board: 3, cell: 0 });
  assert.equal(m.state.nextMarkPlayer, "O");
  assert.equal(m.state.controller, "X");
  assert.equal(m.clocks.running, "X");
  n += 1200;
  m = await play("a", m, "select", { board: 4 });
  assert.equal(m.clocks.running, "O");
  assert.equal((await call("b", "/matches/" + m.id)).state.forcedBoard, 4);
});
test("draw eligibility, cooldown, reaction limits, rematch voting and finished shared replay", async (t) => {
  const { call, match, play } = await fixture(t);
  let m = await match(0);
  await call("a", "/matches/" + m.id + "/share", "POST", {}, 409);
  m = await play("a", m, "react", { reaction: "Nice move" });
  await play("a", m, "react", { reaction: "Nice move" }, 429);
  m = await play("a", m, "draw_offer");
  await play("b", m, "draw_offer", {}, 409);
  await play("a", m, "draw_accept", {}, 409);
  m = await play("b", m, "draw_decline");
  await play("a", m, "draw_offer", {}, 429);
  m = await play("b", m, "draw_offer");
  m = await play("a", m, "draw_accept");
  assert.deepEqual(m.state.outcome, { winner: null, reason: "accepted_draw" });
  const token = (await call("a", "/matches/" + m.id + "/share", "POST", {}))
    .token;
  const replay = await call(null, "/replays/" + token);
  assert.equal(replay.you, null);
  assert.equal(replay.code, null);
  const history = await call("a", "/history");
  assert.equal(history.matches[0].result, "draw");
  m = await play("a", m, "rematch");
  assert.equal(m.rematchId, null);
  m = await play("b", m, "rematch");
  const newMatch = await call("a", "/matches/" + m.rematchId);
  assert.equal(newMatch.you, "O");
  assert.equal(newMatch.state.phase, "normal_turn");
  assert.equal((await call("a", "/me")).profile.draws, 1);
  assert.equal((await call("b", "/me")).profile.xp, 15);
});
test("ranked and casual queues require real opponents, cancellation, seasonal Elo and one settlement", async (t) => {
  const { call, play, db } = await fixture(t);
  await call("a", "/queue", "POST", { mode: "ranked", minutes: 0 }, 400);
  assert.equal(
    (await call("a", "/queue", "POST", { mode: "casual", minutes: 3 })).waiting,
    true,
  );
  assert.equal((await call("a", "/queue", "DELETE")).waiting, false);
  await call("a", "/queue", "POST", { mode: "ranked", minutes: 3 });
  assert.equal(
    (await call("c", "/queue", "POST", { mode: "casual", minutes: 3 })).waiting,
    true,
  );
  const paired = await call("b", "/queue", "POST", {
    mode: "ranked",
    minutes: 3,
  });
  assert.equal((await call("a", "/queue")).matchId, paired.matchId);
  const m = await call("a", "/matches/" + paired.matchId);
  const b = { type: "resign", version: m.version, id: "resign-unique" };
  await Promise.all([
    call("a", "/matches/" + m.id + "/actions", "POST", b),
    call("a", "/matches/" + m.id + "/actions", "POST", b),
  ]);
  assert.equal(
    await db.prepare("SELECT count(*) n FROM events WHERE match_id=?").bind(m.id).first("n"),
    1,
  );
  const a = (await call("a", "/me")).profile,
    op = (await call("b", "/me")).profile;
  assert.equal(a.rating, 984);
  assert.equal(op.rating, 1016);
  assert.equal(a.xp, 10);
  assert.equal(op.xp, 25);
  assert.equal(a.losses, 1);
  const board = await call(null, "/leaderboard");
  assert.equal(board.players[0].id, op.id);
  assert.equal(board.players.length, 2);
  const casual = await call("d", "/queue", "POST", {
    mode: "casual",
    minutes: 3,
  });
  const c = await call("c", "/matches/" + casual.matchId);
  await play("c", c, "resign");
  assert.equal((await call("d", "/me")).profile.rating, 1000);
  assert.equal((await call(null, "/leaderboard")).players.length, 2);
});
test("server deadlines survive reconnect, stale queues expire and rooms expire", async (t) => {
  const { call, match, play } = await fixture(t);
  let now = Date.now();
  const original = Date.now;
  Date.now = () => now;
  t.after(() => (Date.now = original));
  let m = await match(1);
  now += 10_000;
  const rejoined = await call("a", "/matches/" + m.id);
  assert.equal(rejoined.clocks.X, 50_000);
  assert.equal(rejoined.version, m.version);
  now += 50_001;
  await play("a", m, "mark", { board: 0, cell: 0 }, 409);
  m = await call("b", "/matches/" + m.id);
  assert.deepEqual(m.state.outcome, { winner: "O", reason: "timeout" });
  const untimed = await match(0);
  now += 120_001;
  assert.equal(
    (await call("b", "/matches/" + untimed.id)).state.outcome.reason,
    "abandonment",
  );
  const room = await call("a", "/rooms", "POST", { minutes: 3 }, 201);
  await call("b", "/queue", "POST", { mode: "casual", minutes: 1 });
  now += 46_000;
  assert.equal(
    (await call("c", "/queue", "POST", { mode: "casual", minutes: 1 })).waiting,
    true,
  );
  assert.equal((await call("b", "/queue")).waiting, false);
  now += 30 * 60_000;
  await call("b", "/rooms/join", "POST", { code: room.code }, 410);
});
test("social privacy, accepted friend challenges, incoming request control, block and report", async (t) => {
  const { call } = await fixture(t);
  const a = (await call("a", "/me", "PATCH", { name: "Atlas" })).profile,
    b = (await call("b", "/me", "PATCH", { name: "Nyx" })).profile;
  assert.equal((await call("a", "/players?q=Ny")).players[0].id, b.id);
  await call("a", "/friends", "POST", { id: b.id, action: "request" });
  assert.equal((await call("b", "/friends")).incoming[0].id, a.id);
  await call("a", "/friends", "POST", { id: b.id, action: "accept" }, 409);
  await call("b", "/friends", "POST", { id: a.id, action: "accept" });
  const invitation = await call(
    "a",
    "/rooms",
    "POST",
    { minutes: 3, invitee: b.id },
    201,
  );
  assert.equal((await call("b", "/friends")).invites[0].id, invitation.id);
  await call("c", "/rooms/join", "POST", { code: invitation.code }, 403);
  await call("b", "/friends", "POST", {
    id: a.id,
    action: "report",
    reason: "Test report",
  });
  await call(
    "b",
    "/friends",
    "POST",
    { id: a.id, action: "report", reason: "Test report" },
    429,
  );
  await call("b", "/friends", "POST", { id: a.id, action: "block" });
  assert.equal((await call("a", "/friends")).friends.length, 0);
  await call("b", "/rooms/join", "POST", { code: invitation.code }, 403);
  await call("a", "/friends", "POST", { id: b.id, action: "request" }, 403);
  assert.equal((await call("a", "/players?q=Ny")).players.length, 0);
});

test("spectator access requires a participant-created link and cannot submit actions", async (t) => {
  const { db, call, match } = await fixture(t);
  await db.prepare(readFileSync(new URL("../drizzle/0001_spectators.sql", import.meta.url), "utf8")).run();
  const m = await match(0),
    url = "/matches/" + m.id + "/spectators";
  await call("outsider", url, "POST", {}, 404);
  const { token } = await call("a", url, "POST", {});
  const snap = await call(null, "/watch/" + token);
  assert.equal(snap.state.cells.length, 9);
  assert.equal(snap.code, undefined);
  assert.equal(snap.id, undefined);
  await call(
    null,
    "/watch/" + token,
    "POST",
    { type: "mark", board: 0, cell: 0 },
    401,
  );
  await call("b", url, "DELETE");
  await call(null, "/watch/" + token, "GET", undefined, 404);
});

/* BUG-004: Training API authorization regression tests */

test("TB-001 guest training GET is unauthorized", async (t) => {
  const { call } = await fixture(t);

  await call(
    null,
    "/training",
    "GET",
    undefined,
    401,
  );
});

test("TB-002 guest training POST is unauthorized", async (t) => {
  const { call } = await fixture(t);

  await call(
    null,
    "/training",
    "POST",
    { id: "lesson:intro" },
    401,
  );

  const data = await call("a", "/training");

  assert.deepEqual(data.completed, []);
});

test("TB-003 authenticated user starts with empty training progress", async (t) => {
  const { call } = await fixture(t);

  const data = await call("a", "/training");

  assert.deepEqual(data.completed, []);
});

test("TB-004 duplicate training completion remains unique", async (t) => {
  const { call } = await fixture(t);

  const id = "lesson:intro";

  await call("a", "/training", "POST", { id });
  await call("a", "/training", "POST", { id });

  const data = await call("a", "/training");

  assert.deepEqual(data.completed, [id]);
});

test("TB-005 training progress remains isolated between accounts", async (t) => {
  const { call } = await fixture(t);

  await call("a", "/training", "POST", {
    id: "lesson:intro",
  });

  await call("b", "/training", "POST", {
    id: "puzzle:example",
  });

  const accountA = await call("a", "/training");
  const accountB = await call("b", "/training");
  const accountC = await call("c", "/training");

  assert.deepEqual(accountA.completed, [
    "lesson:intro",
  ]);

  assert.deepEqual(accountB.completed, [
    "puzzle:example",
  ]);

  assert.deepEqual(accountC.completed, []);
});

test("TB-006 invalid training identifiers are rejected", async (t) => {
  const { call } = await fixture(t);

  const invalidIds = [
    "",
    " ",
    "invalid item",
    "../invalid",
    "a".repeat(81),
    123,
    null,
  ];

  for (const id of invalidIds) {
    await call(
      "a",
      "/training",
      "POST",
      { id },
      400,
    );
  }

  const data = await call("a", "/training");

  assert.deepEqual(data.completed, []);
});

// ============================================================
// Training account binding — TB-007 to TB-018
// ============================================================

function trainingAccountHeader(userId) {
  return {
    "X-Training-User": encodeURIComponent(userId),
  };
}

test("TB-007 matching account header allows training GET", async (t) => {
  const { call } = await fixture(t);

  await call("a", "/training", "POST", {
    id: "lesson:opening",
  });

  const data = await call(
    "a",
    "/training",
    "GET",
    undefined,
    200,
    trainingAccountHeader("a"),
  );

  assert.deepEqual(data.completed, [
    "lesson:opening",
  ]);
});

test("TB-008 matching account header allows training POST", async (t) => {
  const { call } = await fixture(t);

  const data = await call(
    "a",
    "/training",
    "POST",
    { id: "lesson:redirect" },
    200,
    trainingAccountHeader("a"),
  );

  assert.deepEqual(data.completed, [
    "lesson:redirect",
  ]);

  assert.deepEqual(
    (await call("b", "/training")).completed,
    [],
  );
});

test("TB-009 mismatched account header rejects training GET", async (t) => {
  const { call } = await fixture(t);

  await call("b", "/training", "POST", {
    id: "lesson:claim",
  });

  const data = await call(
    "b",
    "/training",
    "GET",
    undefined,
    409,
    trainingAccountHeader("a"),
  );

  assert.equal(
    data.error,
    "Training account has changed.",
  );

  assert.equal("completed" in data, false);
});

test("TB-010 mismatched account header rejects training POST", async (t) => {
  const { call } = await fixture(t);

  const data = await call(
    "b",
    "/training",
    "POST",
    { id: "lesson:opening" },
    409,
    trainingAccountHeader("a"),
  );

  assert.equal(
    data.error,
    "Training account has changed.",
  );

  assert.deepEqual(
    (await call("a", "/training")).completed,
    [],
  );

  assert.deepEqual(
    (await call("b", "/training")).completed,
    [],
  );
});

test("TB-011 rejected POST preserves both accounts' progress", async (t) => {
  const { call } = await fixture(t);

  await call("a", "/training", "POST", {
    id: "lesson:opening",
  });

  await call("b", "/training", "POST", {
    id: "lesson:redirect",
  });

  await call(
    "b",
    "/training",
    "POST",
    { id: "lesson:claim" },
    409,
    trainingAccountHeader("a"),
  );

  assert.deepEqual(
    (await call("a", "/training")).completed,
    ["lesson:opening"],
  );

  assert.deepEqual(
    (await call("b", "/training")).completed,
    ["lesson:redirect"],
  );
});

test("TB-012 guest GET remains unauthorized with account header", async (t) => {
  const { call } = await fixture(t);

  const data = await call(
    null,
    "/training",
    "GET",
    undefined,
    401,
    trainingAccountHeader("a"),
  );

  assert.equal("completed" in data, false);
});

test("TB-013 guest POST remains unauthorized with account header", async (t) => {
  const { call } = await fixture(t);

  await call(
    null,
    "/training",
    "POST",
    { id: "lesson:opening" },
    401,
    trainingAccountHeader("a"),
  );

  assert.deepEqual(
    (await call("a", "/training")).completed,
    [],
  );
});

test("TB-014 legacy GET without account header remains compatible", async (t) => {
  const { call } = await fixture(t);

  await call("a", "/training", "POST", {
    id: "lesson:opening",
  });

  const data = await call("a", "/training");

  assert.deepEqual(data.completed, [
    "lesson:opening",
  ]);
});

test("TB-015 legacy POST without account header remains compatible", async (t) => {
  const { call } = await fixture(t);

  const data = await call(
    "a",
    "/training",
    "POST",
    { id: "lesson:opening" },
  );

  assert.deepEqual(data.completed, [
    "lesson:opening",
  ]);
});

test("TB-016 empty account header is rejected", async (t) => {
  const { call } = await fixture(t);

  const headers = {
    "X-Training-User": "",
  };

  await call(
    "a",
    "/training",
    "GET",
    undefined,
    409,
    headers,
  );

  await call(
    "a",
    "/training",
    "POST",
    { id: "lesson:opening" },
    409,
    headers,
  );

  assert.deepEqual(
    (await call("a", "/training")).completed,
    [],
  );
});

test("TB-017 accepts a correctly encoded account identifier", async (t) => {
  const { call } = await fixture(t);

  const user = "account:a/b@example.com";

  const headers = trainingAccountHeader(user);

  assert.notEqual(
    headers["X-Training-User"],
    user,
  );

  const result = await call(
    user,
    "/training",
    "POST",
    { id: "lesson:opening" },
    200,
    headers,
  );

  assert.deepEqual(result.completed, [
    "lesson:opening",
  ]);

  const restored = await call(
    user,
    "/training",
    "GET",
    undefined,
    200,
    headers,
  );

  assert.deepEqual(restored.completed, [
    "lesson:opening",
  ]);
});

test("TB-018 stale Account A request cannot modify Account B progress", async (t) => {
  const { call } = await fixture(t);

  const pendingHeaders = trainingAccountHeader("a");

  const pendingBody = {
    id: "lesson:control-self",
  };

  await call(
    "a",
    "/training",
    "POST",
    { id: "lesson:opening" },
    200,
    pendingHeaders,
  );

  await call(
    "b",
    "/training",
    "POST",
    { id: "lesson:redirect" },
    200,
    trainingAccountHeader("b"),
  );

  // Simulate a stale request after switching from A to B.
  await call(
    "b",
    "/training",
    "POST",
    pendingBody,
    409,
    pendingHeaders,
  );

  assert.deepEqual(
    (await call("a", "/training")).completed,
    ["lesson:opening"],
  );

  assert.deepEqual(
    (await call("b", "/training")).completed,
    ["lesson:redirect"],
  );

  // The pending completion can be submitted when A returns.
  const restored = await call(
    "a",
    "/training",
    "POST",
    pendingBody,
    200,
    pendingHeaders,
  );

  assert.deepEqual(restored.completed, [
    "lesson:control-self",
    "lesson:opening",
  ]);

  assert.deepEqual(
    (await call("b", "/training")).completed,
    ["lesson:redirect"],
  );
});
