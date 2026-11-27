import test from "node:test";
import assert from "node:assert/strict";
import {
  newGame,
  applyAction,
  actorToAct,
  legalActions,
  winningLine,
} from "../dist-lib/shared/engine.js";
import {
  getPosition,
  lessons,
  puzzles,
  dailyPuzzle,
  isSolution,
} from "../dist-lib/shared/training.js";

function play(state, action) {
  return applyAction(state, actorToAct(state), action);
}

function solutionResults(item) {
  return item.solutions.map((action) => play(getPosition(item), action));
}

const catalog = [...lessons, ...puzzles];
function get(id) {
  const item = catalog.find((i) => i.id === id);
  assert.ok(item, id);
  return item;
}

test("every teaching position is reached from the opening, and all solutions are legal", () => {
  assert.equal(new Set(catalog.map((i) => i.id)).size, catalog.length);
  for (const item of catalog) {
    let state = newGame();
    for (const action of item.setup) {
      assert.ok(
        legalActions(state).some(
          (a) => JSON.stringify(a) === JSON.stringify(action),
        ),
        item.id,
      );
      state = play(state, action);
    }
    assert.deepEqual(getPosition(item), state);
    const solutions = legalActions(state).filter((a) => isSolution(item, a));
    assert.deepEqual(solutions, item.solutions, item.id);
    assert.ok(solutions.length > 0, item.id);
    assert.ok(solutions.length < legalActions(state).length, item.id);
  }
});

test("ordinary lessons teach opening, redirect, board ownership, and overall alignment", () => {
  assert.equal(solutionResults(get("opening"))[0].forcedBoard, 4);
  assert.equal(solutionResults(get("redirect"))[0].forcedBoard, 2);
  assert.equal(solutionResults(get("claim"))[0].boards[4], "X");
  for (const id of ["alignment", "claim-the-column", "guided-finish"]) {
    const s = solutionResults(get(id))[0];
    assert.equal(s.phase, "finished");
    assert.equal(s.outcome.reason, "alignment");
    assert.ok(winningLine(s.boards, s.outcome.winner));
  }
});

test("control exercises preserve the next marker and distinguish neutral boards", () => {
  const triggered = solutionResults(get("trigger-control"))[0];
  assert.equal(triggered.controller, "X");
  assert.equal(triggered.nextMarkPlayer, "O");
  for (const id of ["control-other", "control-self"]) {
    const item = get(id);
    const before = getPosition(item);
    const after = solutionResults(item)[0];
    assert.equal(
      before.controller === before.nextMarkPlayer,
      id === "control-self",
    );
    assert.equal(after.nextMarkPlayer, before.nextMarkPlayer);
    assert.deepEqual(before.cells, after.cells);
    assert.equal(after.forcedBoard, item.solutions[0].board);
  }
  const release = get("neutral");
  assert.equal(getPosition(release).boards[8], "D");
  const after = solutionResults(release)[0];
  assert.equal(after.controller, null);
  assert.equal(after.forcedBoard, null);
  assert.equal(after.phase, "normal_turn");
  const retain = solutionResults(get("retain-control"))[0];
  assert.equal(retain.controller, "O");
  assert.equal(retain.nextMarkPlayer, "X");
});

test("defensive puzzle covers the only immediate local row threat", () => {
  const item = get("cut-the-row");
  const state = getPosition(item);
  const threats = legalActions(state).filter((a) => {
    const board = state.cells[a.board].slice();
    board[a.cell] = "X";
    return winningLine(board, "X");
  });
  assert.deepEqual(threats, item.solutions);
});

test("capture and win puzzles accept every move meeting the objective", () => {
  for (const id of ["diagonal-claim", "claim-the-column"]) {
    const item = get(id);
    const state = getPosition(item);
    const wins = legalActions(state).filter((action) => {
      const next = play(state, action);
      return id === "diagonal-claim"
        ? next.boards[2] === "X"
        : next.outcome?.winner === "X";
    });
    assert.deepEqual(wins, item.solutions, id);
  }
});

test("control puzzles score every alternative by checking the following legal moves", () => {
  for (const id of [
    "control-trap",
    "safe-destination",
    "winning-destination",
  ]) {
    const item = get(id);
    const state = getPosition(item);
    const matching = legalActions(state).filter((action) => {
      const selected = play(state, action);
      const canWin = legalActions(selected).some(
        (mark) => play(selected, mark).outcome?.winner === state.nextMarkPlayer,
      );
      return id === "winning-destination" ? canWin : !canWin;
    });
    assert.deepEqual(matching, item.solutions, id);
  }
});

test("daily challenge uses a stable UTC date and rotates through all seven puzzles", () => {
  assert.equal(
    dailyPuzzle(new Date("2026-11-26T00:00:00Z")).id,
    dailyPuzzle(new Date("2026-11-26T23:59:59Z")).id,
  );
  const week = Array.from(
    { length: 7 },
    (_, i) => dailyPuzzle(new Date(Date.UTC(2026, 10, 26 + i))).id,
  );
  assert.equal(new Set(week).size, puzzles.length);
});
