import { test } from "node:test";
import assert from "node:assert/strict";
import { MatchSession, DRILL_OPENING } from "../dist-lib/client/match.js";
import {
  newGame,
  actorToAct,
  applyAction,
  legalActions,
} from "../dist-lib/shared/engine.js";

function setup(t) {
  const data = new Map();
  const old = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => data.set(k, String(v)),
      removeItem: (k) => data.delete(k),
    },
  });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, "localStorage", old);
    else delete globalThis.localStorage;
  });
  return data;
}
function session(t) {
  const errors = [];
  const m = new MatchSession(
    () => {},
    (err) => errors.push(err),
  );
  t.after(() => m.dispose());
  return { m, errors };
}
const mark = (board, cell) => ({ type: "mark", board, cell });
const replay = (actions, s = newGame()) =>
  actions.reduce((state, a) => applyAction(state, actorToAct(state), a), s);
const control = [
  mark(4, 0),
  mark(0, 4),
  mark(4, 1),
  mark(1, 4),
  mark(4, 2),
  mark(2, 6),
  mark(6, 4),
];

test("opening drill replays all fourteen marks and a new game starts with 81 choices", (t) => {
  setup(t);
  const { m } = session(t);
  assert.equal(m.title, "Opening drill");
  assert.equal(m.history.length, 14);
  assert.deepEqual(m.state, replay(DRILL_OPENING));
  assert.equal(m.state.forcedBoard, 4);
  assert.equal(m.myTurn, true);
  assert.equal(m.canUndo, false);
  m.start("local", 2, 0);
  assert.equal(m.history.length, 0);
  assert.equal(legalActions(m.state).length, 81);
});
test("undo and redo group control selection with its triggering mark and branching discards redo", async (t) => {
  setup(t);
  const { m } = session(t);
  m.start("local", 1, 0);
  for (const a of control) await m.act(a);
  assert.equal(m.state.controller, "X");
  assert.equal(m.state.nextMarkPlayer, "O");
  await m.act({ type: "select", board: 0 });
  const expected = m.state;
  m.undo();
  assert.deepEqual(m.state, replay(control.slice(0, -1)));
  assert.equal(m.canRedo, true);
  m.redo();
  assert.deepEqual(m.state, expected);
  m.undo();
  await m.act(mark(6, 3));
  assert.equal(m.canRedo, false);
  assert.equal(m.state.forcedBoard, 3);
});
test("clock charges the controller, reload settles timeout exactly once and archived moves replay", async (t) => {
  const data = setup(t);
  let now = 1_000_000;
  t.mock.method(Date, "now", () => now);
  const { m } = session(t);
  m.start("local", 1, 1);
  for (const a of control) await m.act(a);
  now += 2000;
  assert.equal(m.clock("X"), 58000);
  assert.equal(m.clock("O"), 60000);
  await m.act({ type: "select", board: 0 });
  now += 1500;
  assert.equal(m.clock("X"), 58000);
  assert.equal(m.clock("O"), 58500);
  now += 59000;
  m.dispose();
  const { m: next } = session(t);
  await Promise.resolve();
  assert.deepEqual(next.state.outcome, { reason: "timeout", winner: "X" });
  const archive = JSON.parse(data.get("tactix.archive.v1"));
  assert.equal(archive.length, 1);
  assert.deepEqual(
    replay(archive[0].actions, archive[0].initial).cells,
    archive[0].final.cells,
  );
  next.dispose();
  const { m: again } = session(t);
  assert.deepEqual(again.state.outcome, next.state.outcome);
  assert.equal(JSON.parse(data.get("tactix.archive.v1")).length, 1);
});
test("offers, board history, finished matches and alternating rematches survive device persistence", async (t) => {
  const data = setup(t);
  const { m } = session(t);
  m.start("local", 2, 0);
  await m.act(mark(0, 0));
  await m.offerDraw();
  assert.equal(m.drawOffer, "O");
  m.dispose();
  const { m: r } = session(t);
  assert.equal(r.drawOffer, "O");
  assert.deepEqual(r.state, m.state);
  await r.respondDraw(false);
  assert.equal(r.drawOffer, null);
  r.undo();
  assert.equal(r.history.length, 0);
  r.redo();
  await r.offerDraw();
  await r.respondDraw(true);
  assert.equal(r.state.outcome.reason, "accepted_draw");
  assert.equal(r.canUndo, false);
  await r.rematch();
  assert.equal(r.state.nextMarkPlayer, "O");
  assert.equal(r.history.length, 0);
  await r.resign();
  assert.equal(r.state.outcome.winner, "X");
  assert.equal(JSON.parse(data.get("tactix.archive.v1")).length, 2);
  r.restart();
  assert.equal(r.state.outcome, null);
});
test("invalid device save falls back to a legal position", (t) => {
  const data = setup(t);
  data.set("tactix.match.v2", "{}");
  assert.deepEqual(session(t).m.state, replay(DRILL_OPENING));
});
test("undo cancels a pending AI response", async (t) => {
  setup(t);
  const { m } = session(t);
  m.start("ai", 1, 0);
  await m.act(mark(2, 5));
  assert.equal(m.busy, true);
  m.undo();
  assert.equal(m.busy, false);
  assert.equal(m.myTurn, true);
  await new Promise((ok) => setTimeout(ok, 360));
  assert.deepEqual(m.state, newGame());
});
test("AI worker chooses a destination during the human marking turn", async (t) => {
  const data = setup(t);
  const trace = [
    mark(3, 4),
    mark(4, 0),
    mark(0, 4),
    mark(4, 1),
    mark(1, 4),
    mark(4, 2),
    mark(2, 6),
    mark(6, 4),
  ];
  assert.equal(replay(trace).controller, "O");
  assert.equal(replay(trace).nextMarkPlayer, "X");
  let s = newGame();
  const clocks = { X: null, O: null };
  const entries = trace.map((action) => {
    const actor = actorToAct(s);
    s = applyAction(s, actor, action);
    return { actor, action, clocks };
  });
  data.set(
    "tactix.match.v2",
    JSON.stringify({
      id: "test",
      mode: "ai",
      drill: false,
      level: 2,
      minutes: 0,
      opener: "X",
      entries,
      cursor: entries.length,
      clocks,
      since: Date.now(),
      result: null,
      offer: null,
    }),
  );
  const old = Object.getOwnPropertyDescriptor(globalThis, "Worker");
  let received;
  class TestWorker {
    postMessage(payload) {
      received = payload;
      this.onmessage({ data: { action: { type: "select", board: 0 } } });
    }
    terminate() {}
  }
  Object.defineProperty(globalThis, "Worker", {
    configurable: true,
    value: TestWorker,
  });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, "Worker", old);
    else delete globalThis.Worker;
  });
  const { m } = session(t);
  await new Promise((ok) => setTimeout(ok, 360));
  assert.equal(received.state.controller, "O");
  assert.equal(m.state.forcedBoard, 0);
  assert.equal(m.myTurn, true);
  assert.equal(m.state.nextMarkPlayer, "X");
  assert.equal(m.history.at(-1).action.type, "select");
});
function snapshot() {
  return {
    id: "game",
    code: "ROOM",
    mode: "private",
    status: "active",
    version: 1,
    state: newGame(),
    you: "X",
    players: {
      X: { name: "Alice", id: "a", online: true },
      O: { name: "Bob", id: "b", online: true },
    },
    minutes: 1,
    clocks: { X: 60000, O: 60000, asOf: Date.now(), running: "X" },
    events: [],
    drawOffer: null,
    rematchId: null,
    rematchVotes: [],
    season: "test",
  };
}
test("connection loss retries one intent id and only an authoritative snapshot advances the board", async (t) => {
  setup(t);
  const { m, errors } = session(t),
    s = snapshot();
  m.openOnline(s);
  const bodies = [],
    a = mark(1, 5);
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) throw new Error("Disconnected");
    return Response.json({
      ...s,
      state: replay([a]),
      version: 2,
      events: [{ actor: "X", ...a, time: Date.now(), version: 2 }],
    });
  });
  await m.act(a);
  assert.equal(m.connection, "reconnecting");
  assert.deepEqual(m.state, newGame());
  await m.retryOnline();
  assert.deepEqual(bodies[0], bodies[1]);
  assert.deepEqual(Object.keys(bodies[0]).sort(), [
    "board",
    "cell",
    "id",
    "type",
    "version",
  ]);
  assert.equal(m.connection, "online");
  assert.deepEqual(m.state, replay([a]));
  assert.equal(m.history.length, 1);
  assert.equal(m.busy, false);
  assert.equal(errors.length, 1);
});
test("stale online intent is discarded and a current snapshot is fetched", async (t) => {
  setup(t);
  const { m, errors } = session(t),
    s = snapshot(),
    a = mark(0, 3);
  m.openOnline(s);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    calls.push(init.method || "GET");
    return init.method === "POST"
      ? Response.json({ error: "Stale version" }, { status: 409 })
      : Response.json({
          ...s,
          state: replay([a]),
          version: 2,
          events: [{ actor: "X", ...a, version: 2 }],
        });
  });
  await m.act(mark(2, 6));
  assert.deepEqual(errors, ["Stale version"]);
  await m.retryOnline();
  assert.deepEqual(calls, ["POST", "GET"]);
  assert.equal(m.state.forcedBoard, 3);
  assert.equal(m.myTurn, false);
  assert.equal(m.canUndo, false);
});
