import { allowedBoards, type State, type Action } from "../shared/engine.js";

const entities: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
export const esc = (value: unknown) =>
  String(value ?? "").replace(/[&<>"']/g, (c) => entities[c]);
export const coordinate = (n: number) =>
  "ABC"[Math.floor(n / 3)] + ((n % 3) + 1);
export const mark = (player: string) =>
  '<span class="mark ' +
  (player === "X" ? "x" : "o") +
  '" aria-hidden="true"></span>';
export const describe = (action: Action) =>
  action.type === "select"
    ? "Direct to " + coordinate(action.board)
    : coordinate(action.board) + " / " + coordinate(action.cell);

export function board(state: State, interactive: boolean): string {
  const allowed = allowedBoards(state);
  const sectors = state.cells.map((cells, b) => {
    const open = allowed.includes(b),
      owner = state.boards[b];
    const selecting = state.phase === "awaiting_control_selection" && open;
    const buttons = cells
      .map((p, c) => {
        const enabled = interactive && open && !p && !selecting;
        const last = state.lastMove?.board === b && state.lastMove.cell === c;
        const label =
          "Board " +
          coordinate(b) +
          ", cell " +
          coordinate(c) +
          ", " +
          (p ?? "empty") +
          (last ? ", last move" : "");
        return (
          '<button type="button" class="cell' +
          (last ? " last" : "") +
          '" data-board="' +
          b +
          '" data-cell="' +
          c +
          '" aria-label="' +
          label +
          '" ' +
          (enabled ? "" : "disabled") +
          ">" +
          (p ? mark(p) : "") +
          "</button>"
        );
      })
      .join("");
    let overlay = "";
    if (owner)
      overlay =
        '<span class="owned" aria-label="' +
        (owner === "D" ? "Drawn board" : owner + " owns this board") +
        '">' +
        (owner === "D" ? "―" : mark(owner)) +
        "</span>";
    if (selecting && interactive)
      overlay =
        '<button type="button" class="select-sector" data-board="' +
        b +
        '" aria-label="Choose destination ' +
        coordinate(b) +
        '">' +
        coordinate(b) +
        "</button>";
    const classes = [
      "sector",
      open && "allowed",
      state.forcedBoard === b && "forced",
      owner && "closed",
    ]
      .filter(Boolean)
      .join(" ");
    return (
      '<div class="' +
      classes +
      '" role="group" aria-label="Board ' +
      coordinate(b) +
      '">' +
      buttons +
      overlay +
      "</div>"
    );
  });
  return (
    '<div class="board-wrap"><div class="board" role="group" aria-label="TACTIX game board">' +
    sectors.join("") +
    "</div></div>"
  );
}
export function boardAction(target: Element): Action | null {
  const button = target.closest<HTMLButtonElement>("button[data-board]");
  if (!button || button.disabled) return null;
  const b = Number(button.dataset.board);
  return button.dataset.cell === undefined
    ? { type: "select", board: b }
    : { type: "mark", board: b, cell: Number(button.dataset.cell) };
}
function position(el: HTMLButtonElement): [number, number] {
  const b = Number(el.dataset.board),
    c = Number(el.dataset.cell ?? 4);
  return [Math.floor(b / 3) * 3 + Math.floor(c / 3), (b % 3) * 3 + (c % 3)];
}
export function navigateBoard(event: KeyboardEvent): void {
  const shifts: Record<string, [number, number]> = {
    ArrowDown: [1, 0],
    ArrowUp: [-1, 0],
    ArrowRight: [0, 1],
    ArrowLeft: [0, -1],
  };
  if (!shifts[event.key] || !(event.target instanceof HTMLButtonElement))
    return;
  const surface = event.target.closest(".board");
  if (!surface) return;
  const items = [
    ...surface.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
  ];
  const [r, c] = position(event.target),
    [dr, dc] = shifts[event.key];
  for (let step = 1; step <= 9; step++) {
    const rr = (r + step * dr + 9) % 9,
      cc = (c + step * dc + 9) % 9;
    const next = items.find((item) => {
      const [row, col] = position(item);
      return rr === row && cc === col;
    });
    if (next) {
      event.preventDefault();
      next.focus();
      return;
    }
  }
}
