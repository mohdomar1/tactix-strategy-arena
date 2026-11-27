import { test } from "node:test";
import assert from "node:assert/strict";
import {
  newGame,
  applyAction,
  actorToAct,
  legalActions,
  finishGame,
} from "../dist-lib/shared/engine.js";
import { chooseAction, explainAction } from "../dist-lib/shared/ai.js";

test("random policy uses reproducible randomness and samples both ends of the legal list", () => {
  const s = newGame();
  assert.deepEqual(chooseAction(s, 1, { random: () => 0 }), {
    type: "mark",
    board: 0,
    cell: 0,
  });
  assert.deepEqual(chooseAction(s, 1, { random: () => 0.9999 }), {
    type: "mark",
    board: 8,
    cell: 8,
  });
});

test("positional and search levels take immediate overall wins", () => {
  const s = newGame();
  s.forcedBoard = 2;
  s.boards[0] = s.boards[1] = "X";
  s.cells[2][1] = s.cells[2][2] = "X";
  for (const level of [2, 3, 4]) {
    const action = chooseAction(s, level);
    assert.deepEqual(action, { type: "mark", board: 2, cell: 0 });
    assert.match(explainAction(s, action), /wins the match/);
  }
});

test("an AI controller routes the human away from an immediate overall win", () => {
  const s = newGame("O");
  s.boards[0] = s.boards[1] = "X";
  s.boards[4] = "O";
  s.cells[2][0] = s.cells[2][1] = "X";
  const control = applyAction(s, "O", { type: "mark", board: 7, cell: 4 });
  assert.equal(actorToAct(control), "O");
  assert.equal(control.nextMarkPlayer, "X");
  for (const level of [2, 3, 4]) {
    const action = chooseAction(control, level, {
      budgetMs: 200,
      maxNodes: 2000,
    });
    assert.equal(action.type, "select");
    assert.notEqual(action.board, 2);
    assert.equal(applyAction(control, "O", action).nextMarkPlayer, "X");
    assert.match(explainAction(control, action), /marking turn stays with X/);
  }
});

test("the AI can select for itself and claim a winning board on its next action", () => {
  const s = newGame();
  s.boards[0] = s.boards[1] = "O";
  s.cells[2][0] = s.cells[2][2] = "O";
  const control = applyAction(s, "X", { type: "mark", board: 7, cell: 0 });
  for (const level of [3, 4]) {
    const selected = chooseAction(control, level, {
      budgetMs: 500,
      maxNodes: 5000,
    });
    assert.deepEqual(selected, { type: "select", board: 2 });
    const next = applyAction(control, "O", selected);
    const won = applyAction(next, "O", chooseAction(next, level));
    assert.equal(won.outcome.winner, "O");
  }
});

test("every difficulty supports complete games, legal control decisions, and tiny search budgets", () => {
  for (const level of [1, 2, 3, 4]) {
    let state = newGame();
    let controls = 0;
    let events = 0;
    while (!state.outcome) {
      const a = chooseAction(state, level, {
        budgetMs: 1,
        maxNodes: 6,
        random: () => 0.31,
      });
      assert.ok(
        legalActions(state).some(
          (option) => JSON.stringify(a) === JSON.stringify(option),
        ),
      );
      if (a.type === "select") controls++;
      state = applyAction(state, actorToAct(state), a);
      assert.ok(++events <= 162);
    }
    assert.ok(controls > 0);
  }
});

test("no level returns a move for a finished match", () => {
  const end = finishGame(newGame(), "X", "resignation");
  assert.throws(() => chooseAction(end, 4), /no legal actions/);
});
