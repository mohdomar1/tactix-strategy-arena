import { actorToAct, applyAction, newGame } from "./engine.js";
import type { Action, State } from "./engine.js";

export interface TrainingItem {
  id: string;
  title: string;
  description: string;
  hint: string;
  explanation: string;
  setup: Action[];
  solutions: Action[];
}

// Each pair is a board and a cell, both zero-based and in reading order.
// @b selects a board during Positional Control. Every trace starts on an empty board.
function readTrace(trace: string): Action[] {
  if (!trace.trim()) return [];
  return trace
    .trim()
    .split(/\s+/)
    .map((token) => {
      if (/^@[0-8]$/.test(token))
        return { type: "select", board: Number(token[1]) };
      if (/^[0-8]{2}$/.test(token)) {
        return {
          type: "mark",
          board: Number(token[0]),
          cell: Number(token[1]),
        };
      }
      throw new Error("Invalid training trace token: " + token);
    });
}

function item(
  id: string,
  title: string,
  description: string,
  hint: string,
  explanation: string,
  setup: string,
  solutions: string,
): TrainingItem {
  return {
    id,
    title,
    description,
    hint,
    explanation,
    setup: readTrace(setup),
    solutions: readTrace(solutions),
  };
}

export function getPosition(challenge: TrainingItem): State {
  return challenge.setup.reduce(
    (state, action) => applyAction(state, actorToAct(state), action),
    newGame(),
  );
}

export function isSolution(challenge: TrainingItem, action: Action): boolean {
  return challenge.solutions.some((candidate) => {
    if (candidate.board !== action.board || candidate.type !== action.type)
      return false;
    return (
      candidate.type === "select" ||
      (action.type === "mark" && candidate.cell === action.cell)
    );
  });
}

const xTakesCenter = "40 04 41 14 42";
const xDirectsO = xTakesCenter + " 26 64";
const oTakesCenter = "34 40 04 41 14 42";
const grandAlignment =
  "58 85 56 62 28 82 24 42 20 06 60 07 70 08 81 18 87 72 @6 64 48 84 45";
const oCallsAWin =
  "17 75 57 72 22 23 34 42 27 78 80 06 61 10 04 40 07 @4 41 11 16 64";
const defensiveControl =
  "87 74 44 48 83 30 02 20 06 64 45 58 85 54 43 32 25 50 00 08 84 @3 31 18 @2 23";
const neutralRedirect =
  "82 24 47 74 48 87 75 58 88 80 07 70 08 85 57 71 18 84 46 60 06 64 @6 62 28 86 68 81 11 12 20 @8 83";

export const lessons: TrainingItem[] = [
  item(
    "opening",
    "Make your first move",
    "Play X in the center cell of the center board.",
    "Find the middle of the large grid, then the middle of that small grid.",
    "An opening move can use any of the 81 cells. Your center cell sends O to the center board.",
    "",
    "44",
  ),
  item(
    "redirect",
    "Direct the next player",
    "O must play in the center board. Send X to the top-right board.",
    "The position of your cell determines the destination. Choose the top-right cell.",
    "O marked the top-right cell, so X must play in the top-right board.",
    "44",
    "42",
  ),
  item(
    "claim",
    "Claim a small board",
    "Finish X’s three-in-a-row in the center board.",
    "X has the first two cells in the top row.",
    "The top row belongs to X. The center board is now owned and closed, even though it still has empty cells.",
    "40 04 41 14",
    "42",
  ),
  item(
    "trigger-control",
    "Trigger Positional Control",
    "As X, send O to the center board that X already owns.",
    "Mark the center cell in the highlighted board.",
    "The target belongs to X. X now chooses a destination, and O keeps the next marking turn.",
    xTakesCenter + " 26",
    "64",
  ),
  item(
    "control-other",
    "Choose for your opponent",
    "X has Positional Control. Send O to the top-left board.",
    "Select a whole board. Only unfinished boards can receive the next mark.",
    "Choosing added no mark. O now has to mark a cell in the top-left board.",
    xDirectsO,
    "@0",
  ),
  item(
    "control-self",
    "Choose for yourself",
    "X just targeted O’s center board. As O, choose the bottom-left board for your own turn.",
    "The board owner is O, who is also due to place the next mark.",
    "O selected a board and still has the marking turn. A control selection never uses up a turn.",
    oTakesCenter + " 24",
    "@6",
  ),
  item(
    "neutral",
    "Redirect through a draw",
    "The bottom-right board is a draw. Send X there to give X free choice.",
    "Mark the bottom-right cell in the highlighted middle-left board.",
    "A drawn board has no owner. X can mark any empty cell in any unfinished board.",
    neutralRedirect,
    "38",
  ),
  item(
    "alignment",
    "Win the arena",
    "X owns the top-right and bottom-right boards. Claim the missing board in that column.",
    "In the middle-right board, look at the bottom row.",
    "X claimed the middle-right board and completed the large board’s right column. The match ends immediately.",
    grandAlignment,
    "57",
  ),
  item(
    "control-trap",
    "Spot a control trap",
    "O controls the destination, but X marks next. Choose any board where X cannot win the entire match in one mark.",
    "X owns the center and bottom-right boards. The top-left board would complete the diagonal.",
    "X cannot finish an arena alignment on the next mark in this destination. Several boards keep O alive.",
    defensiveControl,
    "@1 @2 @6 @7",
  ),
  item(
    "guided-finish",
    "Play the winning follow-up",
    "O used control to select the top-center board. Find the mark that wins the match.",
    "Fill the gap in the small board’s left column.",
    "O completed a small column, claimed the top-center board and finished the arena’s center column.",
    oCallsAWin + " @1",
    "13",
  ),
];

export const puzzles: TrainingItem[] = [
  item(
    "cut-the-row",
    "Cut the row",
    "Block X’s only one-cell threat in the bottom-right board.",
    "Inspect the bottom row of the board where O must play.",
    "O filled the bottom-left cell, removing X’s chance to finish that row on a later visit.",
    "87 78 88",
    "86",
  ),
  item(
    "diagonal-claim",
    "The missing corner",
    "As X, capture the top-right board in one mark.",
    "Follow the diagonal through X’s center cell.",
    "The top-left cell joins X’s center and bottom-right cells. X claims the board and sends O to the top-left board.",
    "28 82 24 42",
    "20",
  ),
  item(
    "claim-the-column",
    "Claim the column",
    "Find the mark that decides the entire match for X.",
    "Two X-owned boards are in the right column. Complete the bottom row of the board between them.",
    "The small row gives X the middle-right board. All three arena boards in the right column now belong to X.",
    grandAlignment,
    "57",
  ),
  item(
    "winning-destination",
    "Call the winning board",
    "O controls the destination and marks next. Choose the board where that mark can end the game.",
    "O already owns the middle and bottom boards of the arena’s center column.",
    "O can play the middle-left cell of the top-center board to complete both a local column and the arena column.",
    oCallsAWin,
    "@1",
  ),
  item(
    "safe-destination",
    "Deny the diagonal",
    "O has control. Send X to any destination that prevents an immediate arena victory.",
    "X needs the top-left board to finish the large diagonal. Inspect the other open boards.",
    "Every unfinished board except the top-left is safe for this one move. X cannot claim an arena line immediately.",
    defensiveControl,
    "@1 @2 @6 @7",
  ),
  item(
    "neutral-release",
    "Release the redirect",
    "As O, use the drawn board to give X free choice with no intervening control selection.",
    "Match the cell position to the closed neutral board in the bottom-right corner.",
    "The bottom-right cell points to a drawn board. X now chooses any unfinished board on the next marking turn.",
    neutralRedirect,
    "38",
  ),
  item(
    "retain-control",
    "Keep the choice",
    "O marks now. Redirect X to an O-owned board so O gets to choose X’s destination.",
    "The center belongs to O. Play the center cell of the highlighted board.",
    "O targeted its own center board. X is next to mark, while O chooses which unfinished board X must use.",
    oTakesCenter + " 26",
    "64",
  ),
];

/** A shared UTC day boundary makes the featured puzzle consistent across devices. */
export function dailyPuzzle(date = new Date()): TrainingItem {
  const day = Math.floor(date.getTime() / 86_400_000);
  return puzzles[((day % puzzles.length) + puzzles.length) % puzzles.length];
}
