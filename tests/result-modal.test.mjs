
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  newGame,
  applyAction,
  actorToAct,
  finishGame,
} from "../dist-lib/shared/engine.js";

import {
  formatResultReason,
  getMatchStatistics,
  getResultPresentation,
} from "../dist-lib/client/result-modal.js";

const ai = {
  X: "You",
  O: "Tactix AI",
};

const local = {
  X: "Player X",
  O: "Player O",
};

const online = {
  X: "Alice",
  O: "Bob",
};

const end = (winner, reason = "resignation") =>
  finishGame(newGame(), winner, reason);

const mark = (board, cell) => ({
  type: "mark",
  board,
  cell,
});

const select = (board) => ({
  type: "select",
  board,
});

// Replay the legal Positional Control sequence
// from match.test.mjs.

function controlFixture() {
  const actions = [
    mark(4, 0),
    mark(0, 4),
    mark(4, 1),
    mark(1, 4),
    mark(4, 2),
    mark(2, 6),
    mark(6, 4),
    select(0),
  ];

  let state = newGame();
  const history = [];

  for (const action of actions) {
    const actor = actorToAct(state);

    state = applyAction(state, actor, action);

    history.push({ actor, action });
  }

  return { state, history };
}

// Isolated board-ownership fixture,
// not a replay of a full match.

function territoryFixture() {
  const state = newGame();

  state.boards = [
    "X", "O", "D",
    null, "X", "O",
    null, null, null,
  ];

  state.cells = state.boards.map((owner) =>
    owner === "D"
      ? ["X", "O", "X", "X", "O", "O", "O", "X", "X"]
      : owner === null
        ? Array(9).fill(null)
        : [
            owner, owner, owner,
            null, null, null,
            null, null, null,
          ],
  );

  return state;
}

// ========================================
// RESULT PRESENTATION TESTS
// ========================================

test("RT-001 active match has no result", () => {
  assert.equal(
    getResultPresentation(newGame(), "ai", ai, "X"),
    null,
  );
});

test("RT-002 human victory", () => {
  assert.deepEqual(
    getResultPresentation(
      end("X", "timeout"),
      "ai",
      ai,
      "X",
    ),
    {
      kind: "victory",
      heading: "Victory",
      message: "You won the match!",
      winner: "X",
      reason: "Timeout",
    },
  );
});

test("RT-003 human defeat", () => {
  assert.deepEqual(
    getResultPresentation(end("O"), "ai", ai, "X"),
    {
      kind: "defeat",
      heading: "Defeat",
      message: "Tactix AI won the match.",
      winner: "O",
      reason: "Resignation",
    },
  );
});

for (const [id, winner] of [
  ["004", "X"],
  ["005", "O"],
]) {
  test(`RT-${id} local player ${winner} wins`, () => {
    assert.deepEqual(
      getResultPresentation(
        end(winner),
        "local",
        local,
        null,
      ),
      {
        kind: "local-win",
        heading: `Player ${winner} Wins`,
        message: `Player ${winner} won the match.`,
        winner,
        reason: "Resignation",
      },
    );
  });
}

for (const [id, winner] of [
  ["006", "X"],
  ["007", "O"],
]) {
  test(`RT-${id} online ${winner} victory perspective`, () => {
    assert.deepEqual(
      getResultPresentation(
        end(winner),
        "online",
        online,
        winner,
      ),
      {
        kind: "victory",
        heading: "Victory",
        message: "You won the match!",
        winner,
        reason: "Resignation",
      },
    );
  });
}

test("RT-008 online defeat perspective", () => {
  for (const [winner, viewer] of [
    ["X", "O"],
    ["O", "X"],
  ]) {
    assert.deepEqual(
      getResultPresentation(
        end(winner),
        "online",
        online,
        viewer,
      ),
      {
        kind: "defeat",
        heading: "Defeat",
        message: `${online[winner]} won the match.`,
        winner,
        reason: "Resignation",
      },
    );
  }
});

test("RT-009 draw presentation", () => {
  for (const [mode, players, viewer] of [
    ["ai", ai, "X"],
    ["local", local, null],
    ["online", online, "O"],
  ]) {
    assert.deepEqual(
      getResultPresentation(
        end(null, "accepted_draw"),
        mode,
        players,
        viewer,
      ),
      {
        kind: "draw",
        heading: "Draw",
        message: "Neither player won the match.",
        winner: null,
        reason: "Draw by Agreement",
      },
    );
  }
});

test("RT-010 neutral result for null viewer", () => {
  assert.deepEqual(
    getResultPresentation(
      end("O"),
      "online",
      online,
      null,
    ),
    {
      kind: "local-win",
      heading: "Player O Wins",
      message: "Bob won the match.",
      winner: "O",
      reason: "Resignation",
    },
  );
});

// ========================================
// RESULT REASON TESTS
// ========================================

for (const [id, reason, expected] of [
  ["011", "alignment", "Strategic Victory"],
  ["012", "resignation", "Resignation"],
  ["013", "timeout", "Timeout"],
  ["014", "accepted_draw", "Draw by Agreement"],
  ["015", "full_board_draw", "Board Completion"],
  ["016", "abandonment", "Abandonment"],
  ["017", "custom_match_reason", "Custom Match Reason"],
]) {
  test(`RT-${id} format ${reason}`, () => {
    assert.equal(
      formatResultReason(reason),
      expected,
    );
  });
}

// ========================================
// MATCH STATISTICS TESTS
// ========================================

test("RT-018 empty match statistics", () => {
  assert.deepEqual(
    getMatchStatistics(newGame(), []),
    {
      totalActions: 0,
      markingMoves: 0,
      controlSelections: 0,
      xBoards: 0,
      oBoards: 0,
      drawnBoards: 0,
      unfinishedBoards: 9,
    },
  );
});

for (const [id, key, expected] of [
  ["019", "markingMoves", 7],
  ["020", "controlSelections", 1],
  ["021", "totalActions", 8],
]) {
  test(`RT-${id} calculate ${key}`, () => {
    const { state, history } = controlFixture();

    const stats = getMatchStatistics(
      state,
      history,
    );

    assert.equal(stats[key], expected);

    assert.equal(
      stats.totalActions,
      stats.markingMoves + stats.controlSelections,
    );
  });
}

// ========================================
// TERRITORY STATISTICS TESTS
// ========================================

for (const [id, key, expected] of [
  ["022", "xBoards", 2],
  ["023", "oBoards", 2],
  ["024", "drawnBoards", 1],
  ["025", "unfinishedBoards", 4],
]) {
  test(`RT-${id} calculate ${key}`, () => {
    assert.equal(
      getMatchStatistics(
        territoryFixture(),
        [],
      )[key],
      expected,
    );
  });
}

test("RT-026 territory count equals nine", () => {
  const { state, history } = controlFixture();

  for (const [s, h] of [
    [newGame(), []],
    [state, history],
    [territoryFixture(), []],
  ]) {
    const stats = getMatchStatistics(s, h);

    assert.equal(
      stats.xBoards +
        stats.oBoards +
        stats.drawnBoards +
        stats.unfinishedBoards,
      9,
    );
  }
});

// ========================================
// STATE IMMUTABILITY TESTS
// ========================================

test("RT-027 statistics do not mutate state or history", () => {
  const { state, history } = controlFixture();

  const before = structuredClone({
    state,
    history,
  });

  getMatchStatistics(state, history);

  assert.deepEqual(
    { state, history },
    before,
  );
});

test("RT-028 presentation does not mutate state or players", () => {
  const state = end("X", "timeout");

  const players = { ...ai };

  const before = structuredClone({
    state,
    players,
  });

  getResultPresentation(
    state,
    "ai",
    players,
    "X",
  );

  assert.deepEqual(
    { state, players },
    before,
  );
});
