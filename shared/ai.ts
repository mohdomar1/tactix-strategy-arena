import {
  actorToAct,
  allowedBoards,
  applyAction,
  legalActions,
  LINES,
  other,
} from "./engine.js";
import type { Action, Player, State, Territory } from "./engine.js";

export interface SearchOptions {
  random?: () => number;
  budgetMs?: number;
  maxNodes?: number;
}

const MATE = 100_000;
const OPEN_LINE_VALUE = [0, 1, 8, 35];
const MACRO_LINE_VALUE = [0, 38, 195, 2_000];

function potential(
  cells: readonly Territory[],
  player: Player,
  weights: number[],
): number {
  let total = 0;
  for (const line of LINES) {
    let owned = 0;
    let open = true;
    for (const index of line) {
      if (cells[index] === player) owned++;
      else if (cells[index] !== null) {
        open = false;
        break;
      }
    }
    if (open) total += weights[owned];
  }
  return total;
}

function canClaim(state: State, board: number, player: Player): boolean {
  return LINES.some((line) => {
    const [a, b, c] = line.map((index) => state.cells[board][index]);
    return (
      (a === null && b === player && c === player) ||
      (b === null && a === player && c === player) ||
      (c === null && a === player && b === player)
    );
  });
}

function evaluate(state: State, root: Player, ply = 0): number {
  if (state.outcome) {
    if (state.outcome.winner === null) return 0;
    return state.outcome.winner === root ? MATE - ply : -MATE + ply;
  }
  const opponent = other(root);
  let score =
    potential(state.boards, root, MACRO_LINE_VALUE) -
    potential(state.boards, opponent, MACRO_LINE_VALUE);
  for (let board = 0; board < 9; board++) {
    const owner = state.boards[board];
    if (owner === root) score += 60;
    if (owner === opponent) score -= 60;
    if (owner === null) {
      score +=
        potential(state.cells[board], root, OPEN_LINE_VALUE) -
        potential(state.cells[board], opponent, OPEN_LINE_VALUE);
    }
  }
  // A local threat matters more when routing actually gives its owner a turn there.
  const marker = state.nextMarkPlayer;
  const destinations = allowedBoards(state);
  const getsChoice = state.controller === null || state.controller === marker;
  const canTakeBoard = getsChoice
    ? destinations.some((board) => canClaim(state, board, marker))
    : destinations.every((board) => canClaim(state, board, marker));
  if (canTakeBoard) score += marker === root ? 45 : -45;
  return score;
}

interface Candidate {
  action: Action;
  next: State;
  value: number;
}

/** A controller may act twice consecutively or select the destination for the opponent. */
function rankedCandidates(
  state: State,
  root: Player,
  ply: number,
  count?: () => void,
): Candidate[] {
  const actor = actorToAct(state);
  const options = legalActions(state).map((action) => {
    count?.();
    const next = applyAction(state, actor, action);
    return { action, next, value: evaluate(next, root, ply + 1) };
  });
  return options.sort((a, b) =>
    actor === root ? b.value - a.value : a.value - b.value,
  );
}

/**
 * 1 random; 2 scores immediate positions; 3 examines the opponent's response;
 * 4 extends alpha-beta search iteratively, retaining the last completely searched depth.
 * Depth counts marks. A destination selection followed by its marking turn is searched together.
 */
export function chooseAction(
  state: State,
  level: number,
  options: SearchOptions = {},
): Action {
  const legal = legalActions(state);
  if (!legal.length) throw new Error("There are no legal actions.");
  if (level <= 1) {
    const random = options.random ?? Math.random;
    return legal[
      Math.min(
        legal.length - 1,
        Math.max(0, Math.floor(random() * legal.length)),
      )
    ];
  }

  const root = actorToAct(state);
  const deadline =
    performance.now() + (options.budgetMs ?? (level === 3 ? 200 : 380));
  const maxNodes = options.maxNodes ?? (level === 3 ? 12_000 : 40_000);
  const ranked = rankedCandidates(state, root, 0);
  let best = ranked[0].action;
  if (level < 3 || ranked[0].value >= MATE - 1 || ranked.length === 1)
    return best;

  const exhausted = Symbol("search budget exhausted");
  let nodes = 0;
  function count() {
    nodes++;
    if (nodes > maxNodes || (nodes % 16 === 0 && performance.now() >= deadline))
      throw exhausted;
  }

  function search(
    current: State,
    marksLeft: number,
    alpha: number,
    beta: number,
    ply: number,
  ): number {
    if (
      current.outcome ||
      (marksLeft <= 0 && current.phase === "normal_turn")
    ) {
      return evaluate(current, root, ply);
    }
    const maximize = actorToAct(current) === root;
    let bestScore = maximize ? -Infinity : Infinity;
    for (const { action, next } of rankedCandidates(
      current,
      root,
      ply,
      count,
    )) {
      const value = search(
        next,
        marksLeft - Number(action.type === "mark"),
        alpha,
        beta,
        ply + 1,
      );
      bestScore = maximize
        ? Math.max(bestScore, value)
        : Math.min(bestScore, value);
      if (maximize) alpha = Math.max(alpha, bestScore);
      else beta = Math.min(beta, bestScore);
      if (alpha >= beta) break;
    }
    return bestScore;
  }

  for (let depth = 1; depth <= (level === 3 ? 2 : 5); depth++) {
    let candidate = best;
    let alpha = -Infinity;
    try {
      for (const { action, next } of ranked) {
        const score = search(
          next,
          depth - Number(action.type === "mark"),
          alpha,
          Infinity,
          1,
        );
        if (score > alpha) {
          candidate = action;
          alpha = score;
        }
      }
    } catch (error) {
      if (error !== exhausted) throw error;
      break;
    }
    best = candidate;
    if (alpha > MATE - 100) break;
  }
  return best;
}

/** Verifiable, position-specific effects for offline practice and post-match review. */
export function explainAction(state: State, action: Action): string {
  const actor = actorToAct(state);
  const next = applyAction(state, actor, action);
  if (action.type === "select") {
    return (
      actor +
      " directs " +
      state.nextMarkPlayer +
      " to board " +
      (action.board + 1) +
      ". The marking turn stays with " +
      state.nextMarkPlayer +
      "."
    );
  }
  if (next.outcome?.winner === actor)
    return "This mark completes a line of three owned boards and wins the match.";
  if (next.outcome)
    return "This mark closes the final board and draws the match.";
  const claim =
    next.boards[action.board] === actor
      ? "This mark claims board " + (action.board + 1) + ". "
      : "";
  if (next.controller)
    return (
      claim +
      "The target belongs to " +
      next.controller +
      ", who chooses the next destination."
    );
  if (next.forcedBoard === null)
    return (
      claim +
      "The target is drawn. " +
      next.nextMarkPlayer +
      " can choose any open board."
    );
  return (
    claim +
    "This mark sends " +
    next.nextMarkPlayer +
    " to board " +
    (next.forcedBoard + 1) +
    "."
  );
}
