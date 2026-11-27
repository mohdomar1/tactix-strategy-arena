import { test } from "node:test";
import assert from "node:assert/strict";
import {
  newGame,
  applyAction,
  actorToAct,
  finishGame,
  allowedBoards,
  legalActions,
  winningLine,
  isAction,
  LINES,
} from "../dist-lib/shared/engine.js";

const mark = (board, cell) => ({ type: "mark", board, cell });
const select = (board) => ({ type: "select", board });
const play = (s, a) => applyAction(s, actorToAct(s), a);
const drawn = ["X", "O", "X", "X", "O", "O", "O", "X", "X"];

// Small local fixtures isolate each rule. Reachability from the empty board is tested
// separately below by replaying complete seeded matches without editing any board.
function claimed(s, n, owner) {
  s.boards[n] = owner;
  s.cells[n] =
    owner === "D"
      ? drawn.slice()
      : [owner, owner, owner, null, null, null, null, null, null];
}

test("the first turn exposes exactly 81 distinct legal marks in nine independent boards", () => {
  const s = newGame();
  assert.equal(s.phase, "normal_turn");
  assert.equal(actorToAct(s), "X");
  assert.equal(new Set(s.cells).size, 9);
  assert.ok(s.cells.every((b) => b.length === 9 && b.every((v) => v === null)));
  assert.deepEqual(allowedBoards(s), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(new Set(legalActions(s).map((a) => JSON.stringify(a))).size, 81);
  assert.equal(actorToAct(newGame("O")), "O");
});

test("a normal mark redirects, alternates, preserves input and remembers the latest placement", () => {
  const s = newGame();
  const next = play(s, mark(8, 4));
  assert.equal(s.cells[8][4], null);
  assert.equal(next.cells[8][4], "X");
  assert.deepEqual(next.lastMove, { board: 8, cell: 4, player: "X" });
  assert.equal(actorToAct(next), "O");
  assert.equal(next.forcedBoard, 4);
  assert.deepEqual(allowedBoards(next), [4]);
  assert.equal(legalActions(next).length, 9);
  assert.throws(() => applyAction(next, "X", mark(4, 0)), /action/);
  assert.throws(() => play(next, mark(8, 0)), /required board/);
  assert.throws(() => play(next, select(4)), /Positional Control/);
  assert.throws(() => play(play(next, mark(4, 8)), mark(8, 4)), /occupied/);
});

test("external inputs require exact action shapes and integer indexes", () => {
  for (const a of [
    null,
    [],
    {},
    5,
    { type: "invent", board: 0 },
    { type: "mark", board: 1 },
    mark("1", 3),
    mark(3, 9),
    mark(-1, 5),
    mark(3, 1.5),
    { ...mark(2, 1), winner: "X" },
    { type: "select", board: 2, cell: 3 },
    { type: "select", board: NaN },
  ]) {
    assert.equal(isAction(a), false);
    assert.throws(() => play(newGame(), a), /Invalid action/);
  }
});

for (const line of LINES) {
  test(
    "small and overall alignments close immediately at " + line.join("-"),
    () => {
      const [a, b, c] = line;
      const s = newGame("O");
      s.cells[7][a] = s.cells[7][b] = "O";
      const next = play(s, mark(7, c));
      assert.equal(next.boards[7], "O");
      assert.deepEqual(winningLine(next.cells[7], "O"), line);
      assert.ok(!allowedBoards(next).includes(7));
      const macro = newGame();
      claimed(macro, a, "X");
      claimed(macro, b, "X");
      macro.cells[c][0] = macro.cells[c][1] = "X";
      const end = play(macro, mark(c, 2));
      assert.equal(end.phase, "finished");
      assert.deepEqual(end.outcome, { winner: "X", reason: "alignment" });
      assert.deepEqual(legalActions(end), []);
    },
  );
}

test("a full neutral board closes permanently and targeting it permits free choice", () => {
  const s = newGame();
  s.cells[8] = drawn.slice();
  s.cells[8][8] = null;
  const next = play(s, mark(8, 8));
  assert.equal(next.boards[8], "D");
  assert.equal(next.controller, null);
  assert.equal(next.forcedBoard, null);
  assert.equal(actorToAct(next), "O");
  assert.equal(allowedBoards(next).length, 8);
  assert.throws(() => play(next, mark(8, 0)), /closed/);
  assert.equal(play(next, mark(4, 0)).forcedBoard, 0);
});

for (const [marker, owner] of [
  ["X", "X"],
  ["X", "O"],
  ["O", "O"],
  ["O", "X"],
]) {
  test(
    marker +
      " targets a board owned by " +
      owner +
      " and only the owner selects the next destination",
    () => {
      const s = newGame(marker);
      claimed(s, 4, owner);
      const selected = play(s, mark(3, 4));
      const nextMarker = marker === "X" ? "O" : "X";
      assert.equal(selected.nextMarkPlayer, nextMarker);
      assert.equal(selected.phase, "awaiting_control_selection");
      assert.equal(actorToAct(selected), owner);
      assert.equal(selected.controller, owner);
      assert.equal(selected.forcedBoard, null);
      assert.equal(legalActions(selected).length, 8);
      assert.ok(
        legalActions(selected).every(
          (a) => a.type === "select" && a.board !== 4,
        ),
      );
      assert.throws(
        () => applyAction(selected, owner === "X" ? "O" : "X", select(2)),
        /action/,
      );
      assert.throws(() => play(selected, mark(2, 0)), /Choose a destination/);
      assert.throws(() => play(selected, select(4)), /closed/);
      const next = play(selected, select(2));
      assert.deepEqual(next.cells, selected.cells);
      assert.deepEqual(next.boards, selected.boards);
      assert.deepEqual(next.lastMove, selected.lastMove);
      assert.equal(next.controller, null);
      assert.equal(next.nextMarkPlayer, nextMarker);
      assert.equal(next.forcedBoard, 2);
      assert.equal(play(next, mark(2, 5)).cells[2][5], nextMarker);
    },
  );
}

test("ownership created by a mark is resolved before redirection to the very same board", () => {
  const s = newGame();
  s.cells[4][3] = s.cells[4][5] = "X";
  const next = play(s, mark(4, 4));
  assert.equal(next.boards[4], "X");
  assert.equal(next.controller, "X");
  assert.equal(next.nextMarkPlayer, "O");
  assert.ok(!allowedBoards(next).includes(4));
});

test("match-ending alignment takes precedence over control and subsequent input", () => {
  const s = newGame();
  claimed(s, 0, "X");
  claimed(s, 1, "X");
  s.cells[2][1] = s.cells[2][2] = "X";
  const end = play(s, mark(2, 0));
  assert.deepEqual(end.outcome, { winner: "X", reason: "alignment" });
  assert.equal(end.controller, null);
  assert.deepEqual(allowedBoards(end), []);
  assert.throws(() => actorToAct(end), /finished/);
  assert.throws(() => applyAction(end, "X", select(4)), /finished/);
  assert.throws(() => finishGame(end, "O", "timeout"), /finished/);
});

test("one unfinished board still requires an owner selection, and the last neutral closure draws", () => {
  const s = newGame("O");
  for (let i = 0; i < 8; i++) claimed(s, i, i === 4 ? "O" : "D");
  const next = play(s, mark(8, 4));
  assert.deepEqual(legalActions(next), [select(8)]);
  assert.equal(play(next, select(8)).forcedBoard, 8);
  const endSetup = newGame();
  for (let i = 0; i < 8; i++) claimed(endSetup, i, "D");
  endSetup.cells[8] = drawn.slice();
  endSetup.cells[8][8] = null;
  const end = play(endSetup, mark(8, 8));
  assert.deepEqual(end.outcome, { winner: null, reason: "full_board_draw" });
  assert.equal(end.phase, "finished");
});

test("resign, timeout, abandonment and agreed draw can end a control phase without consuming a turn", () => {
  const s = newGame();
  claimed(s, 2, "X");
  const control = play(s, mark(4, 2));
  for (const [winner, reason] of [
    ["O", "resignation"],
    ["O", "timeout"],
    ["X", "abandonment"],
    [null, "agreed_draw"],
  ]) {
    const end = finishGame(control, winner, reason);
    assert.deepEqual(end.outcome, { winner, reason });
    assert.equal(end.controller, null);
    assert.deepEqual(end.cells, control.cells);
    assert.equal(control.phase, "awaiting_control_selection");
  }
});

test("200 seeded legal full games replay deterministically and exercise every destination case", () => {
  const observed = new Set();
  function random(seed) {
    let word = seed;
    return () => {
      word = (Math.imul(word, 1664525) + 1013904223) >>> 0;
      return word / 2 ** 32;
    };
  }
  for (let seed = 1; seed <= 200; seed++) {
    const rng = random(seed);
    let state = newGame();
    const events = [];
    while (!state.outcome) {
      const legal = legalActions(state);
      assert.ok(legal.length);
      const action = legal[Math.floor(rng() * legal.length)];
      const actor = actorToAct(state);
      const next = applyAction(state, actor, action);
      if (action.type === "select") {
        observed.add(next.nextMarkPlayer === actor ? "self" : "opponent");
        assert.equal(next.nextMarkPlayer, state.nextMarkPlayer);
      } else if (!next.outcome) {
        observed.add("target-" + (next.boards[action.cell] ?? "open"));
        if (next.boards[action.board] && action.board === action.cell)
          observed.add("just-closed");
      }
      if (next.outcome) observed.add(next.outcome.reason);
      events.push(action);
      assert.ok(events.length < 163);
      state = next;
    }
    assert.deepEqual(events.reduce(play, newGame()), state);
  }
  for (const key of [
    "self",
    "opponent",
    "target-open",
    "target-X",
    "target-O",
    "target-D",
    "just-closed",
    "alignment",
    "full_board_draw",
  ]) {
    assert.ok(observed.has(key), "missing replay witness: " + key);
  }
});
