/** The rule engine has no DOM, database, timer, network, or random dependencies. */
export type Player = "X" | "O";
export type Cell = Player | null;
export type Territory = Player | "D" | null;
export type Phase = "normal_turn" | "awaiting_control_selection" | "finished";
export type Action =
  | { type: "mark"; board: number; cell: number }
  | { type: "select"; board: number };

export interface State {
  cells: Cell[][];
  boards: Territory[];
  phase: Phase;
  nextMarkPlayer: Player;
  controller: Player | null;
  /** null means free choice during a marking turn. */
  forcedBoard: number | null;
  outcome: { winner: Player | null; reason: string } | null;
  lastMove: { board: number; cell: number; player: Player } | null;
}

export const LINES: readonly (readonly [number, number, number])[] = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

export function other(player: Player): Player {
  return player === "X" ? "O" : "X";
}

export function newGame(first: Player = "X"): State {
  return {
    cells: Array.from({ length: 9 }, () => Array<Cell>(9).fill(null)),
    boards: Array<Territory>(9).fill(null),
    phase: "normal_turn",
    nextMarkPlayer: first,
    controller: null,
    forcedBoard: null,
    outcome: null,
    lastMove: null,
  };
}

/** Callers stop clocks/input on finished states before asking who must act. */
export function actorToAct(state: State): Player {
  if (state.phase === "finished") throw new Error("This match has finished.");
  return state.controller ?? state.nextMarkPlayer;
}

export function allowedBoards(state: State): number[] {
  if (state.phase === "finished") return [];
  if (state.forcedBoard !== null) return [state.forcedBoard];
  const open: number[] = [];
  state.boards.forEach((owner, board) => {
    if (owner === null) open.push(board);
  });
  return open;
}

export function legalActions(state: State): Action[] {
  const boards = allowedBoards(state);
  if (state.phase === "awaiting_control_selection") {
    return boards.map((board) => ({ type: "select", board }));
  }
  const actions: Action[] = [];
  for (const board of boards) {
    state.cells[board].forEach((value, cell) => {
      if (value === null) actions.push({ type: "mark", board, cell });
    });
  }
  return actions;
}

export function winningLine(
  values: readonly Territory[],
  player: Player,
): readonly number[] | null {
  return (
    LINES.find(
      ([a, b, c]) =>
        values[a] === player && values[b] === player && values[c] === player,
    ) ?? null
  );
}

/** Match services determine non-board outcomes (time, resignation, agreed draws). */
export function finishGame(
  state: State,
  winner: Player | null,
  reason: string,
): State {
  if (state.phase === "finished") throw new Error("This match has finished.");
  return {
    ...state,
    phase: "finished",
    controller: null,
    forcedBoard: null,
    outcome: { winner, reason },
  };
}

function isIndex(value: unknown): boolean {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 8
  );
}

/** Validate runtime inputs too: JSON and old device saves do not carry TypeScript types. */
export function isAction(value: unknown): value is Action {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (
    !Object.hasOwn(record, "type") ||
    !Object.hasOwn(record, "board") ||
    !isIndex(record.board)
  )
    return false;
  const keys = Object.keys(record);
  if (record.type === "select") return keys.length === 2;
  return (
    record.type === "mark" &&
    keys.length === 3 &&
    Object.hasOwn(record, "cell") &&
    isIndex(record.cell)
  );
}

export function applyAction(
  state: State,
  actor: Player,
  action: Action,
): State {
  if (state.phase === "finished") throw new Error("This match has finished.");
  if (!isAction(action))
    throw new Error("Invalid action. Use board and cell indexes from 0 to 8.");
  if (actor !== actorToAct(state))
    throw new Error("It is " + actorToAct(state) + "’s action.");

  if (
    state.phase === "awaiting_control_selection" &&
    action.type !== "select"
  ) {
    throw new Error("Choose a destination board before placing a mark.");
  }
  if (state.phase === "normal_turn" && action.type !== "mark") {
    throw new Error(
      "A destination can only be selected during Positional Control.",
    );
  }
  if (state.boards[action.board] !== null)
    throw new Error("That board is closed.");
  if (action.type === "select") {
    return {
      ...state,
      phase: "normal_turn",
      controller: null,
      forcedBoard: action.board,
    };
  }

  const { board, cell } = action;
  if (state.forcedBoard !== null && board !== state.forcedBoard) {
    throw new Error("Play in the required board.");
  }
  if (state.cells[board][cell] !== null)
    throw new Error("That cell is occupied.");

  const local = state.cells[board].slice();
  local[cell] = actor;
  const cells = state.cells.slice();
  cells[board] = local;
  const claim = winningLine(local, actor)
    ? actor
    : local.includes(null)
      ? null
      : "D";
  const boards = claim ? state.boards.slice() : state.boards;
  if (claim) boards[board] = claim;
  const next: State = {
    cells,
    boards,
    lastMove: { board, cell, player: actor },
    nextMarkPlayer: other(actor),
    controller: null,
    forcedBoard: null,
    phase: "normal_turn",
    outcome: null,
  };

  if (claim === actor && winningLine(boards, actor))
    return finishGame(next, actor, "alignment");
  if (claim && !boards.includes(null))
    return finishGame(next, null, "full_board_draw");

  // Resolve the destination using ownership AFTER the mark, even if board === cell.
  const target = boards[cell];
  if (target === null) next.forcedBoard = cell;
  if (target === "X" || target === "O") {
    next.phase = "awaiting_control_selection";
    next.controller = target;
  }
  return next;
}
