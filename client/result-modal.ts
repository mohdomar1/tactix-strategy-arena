
import type {
  Action,
  Player,
  State,
} from "../shared/engine.js";

export type ResultMode = "local" | "ai" | "online";

export type ResultKind =
  | "victory"
  | "defeat"
  | "draw"
  | "local-win";

export interface ResultPresentation {
  kind: ResultKind;
  heading: string;
  message: string;
  winner: Player | null;
  reason: string;
}

export interface MatchStatistics {
  totalActions: number;
  markingMoves: number;
  controlSelections: number;
  xBoards: number;
  oBoards: number;
  drawnBoards: number;
  unfinishedBoards: number;
}

export function formatResultReason(reason: string): string {
  switch (reason) {
    case "alignment":
      return "Strategic Victory";

    case "full_board_draw":
      return "Board Completion";

    case "resignation":
      return "Resignation";

    case "timeout":
      return "Timeout";

    case "accepted_draw":
      return "Draw by Agreement";

    case "abandonment":
      return "Abandonment";

    default:
      return reason
        .replaceAll("_", " ")
        .replace(/\b\w/g, (character) =>
          character.toUpperCase(),
        );
  }
}

export function getMatchStatistics(
  state: State,
  history: readonly { action: Action }[],
): MatchStatistics {
  return {
    totalActions: history.length,

    markingMoves: history.filter(
      (entry) => entry.action.type === "mark",
    ).length,

    controlSelections: history.filter(
      (entry) => entry.action.type === "select",
    ).length,

    xBoards: state.boards.filter(
      (owner) => owner === "X",
    ).length,

    oBoards: state.boards.filter(
      (owner) => owner === "O",
    ).length,

    drawnBoards: state.boards.filter(
      (owner) => owner === "D",
    ).length,

    unfinishedBoards: state.boards.filter(
      (owner) => owner === null,
    ).length,
  };
}

export function getResultPresentation(
  state: State,
  mode: ResultMode,
  players: Record<Player, string>,
  viewer: Player | null,
): ResultPresentation | null {
  const outcome = state.outcome;

  if (state.phase !== "finished" || !outcome) {
    return null;
  }

  const winner = outcome.winner;
  const reason = formatResultReason(outcome.reason);

  if (winner === null) {
    return {
      kind: "draw",
      heading: "Draw",
      message: "Neither player won the match.",
      winner: null,
      reason,
    };
  }

  if (mode === "local" || viewer === null) {
    return {
      kind: "local-win",
      heading: `Player ${winner} Wins`,
      message: `${players[winner]} won the match.`,
      winner,
      reason,
    };
  }

  const won = winner === viewer;

  return {
    kind: won ? "victory" : "defeat",
    heading: won ? "Victory" : "Defeat",
    message: won
      ? "You won the match!"
      : `${players[winner]} won the match.`,
    winner,
    reason,
  };
}

export interface ResultModalOptions {
  state: State;
  mode: ResultMode;
  players: Record<Player, string>;
  viewer: Player | null;
  history: readonly { action: Action }[];
  level?: number;
  matchTitle: string;

  onPlayAgain: () => void;
  onReviewMatch: () => void;
  onMainMenu: () => void;
}

let resultDialog: HTMLDialogElement | null = null;

function escapeHtml(value: unknown): string {
  const entities: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };

  return String(value ?? "").replace(
    /[&<>"']/g,
    (character) => entities[character],
  );
}

export function closeResultModal(): void {
  if (resultDialog?.open) {
    resultDialog.close();
  }
}

export function showResultModal(
  options: ResultModalOptions,
): void {
  const result = getResultPresentation(
    options.state,
    options.mode,
    options.players,
    options.viewer,
  );

  if (!result) {
    return;
  }

  const stats = getMatchStatistics(
    options.state,
    options.history,
  );

  if (!resultDialog) {
    resultDialog = document.createElement("dialog");

    resultDialog.id = "match-result-modal";

    resultDialog.className = "match-result-modal";

    resultDialog.setAttribute(
      "aria-labelledby",
      "result-heading",
    );

    resultDialog.setAttribute(
      "aria-describedby",
      "result-message",
    );

    document.body.appendChild(resultDialog);
  }

  if (resultDialog.open) {
    return;
  }

  const playerStatus = (player: Player): string => {
    if (result.winner === null) {
      return "Draw";
    }

    return result.winner === player
      ? "Winner"
      : "Defeated";
  };

  const playerCard = (player: Player): string => {
    const symbolClass = player.toLowerCase();

    const winnerClass =
      result.winner === player
        ? " result-player-winner"
        : "";

    return `
      <div class="result-player${winnerClass}">
        <span class="result-symbol ${symbolClass}">
          ${player}
        </span>

        <strong>
          ${escapeHtml(options.players[player])}
        </strong>

        <small>
          ${playerStatus(player)}
        </small>
      </div>
    `;
  };

  const emblem =
    result.kind === "draw"
      ? "="
      : result.winner ?? "";

  const territory = options.state.boards
    .map((owner) => {
      const ownerClass =
        owner === "X"
          ? "x"
          : owner === "O"
            ? "o"
            : owner === "D"
              ? "drawn"
              : "unfinished";

      return `
        <span
          class="result-territory-cell ${ownerClass}"
          aria-hidden="true"
        ></span>
      `;
    })
    .join("");

  const difficulty =
    options.mode === "ai" &&
    options.level !== undefined
      ? `
        <div class="result-stat">
          <span>AI difficulty</span>
          <strong>${escapeHtml(options.level)}</strong>
        </div>
      `
      : "";

  const playAgainLabel =
    options.mode === "online"
      ? "Request Rematch"
      : "Play Again";

  resultDialog.dataset.result = result.kind;

  resultDialog.innerHTML = `
    <div class="result-header">
      <span>TACTIX · MATCH COMPLETE</span>

      <button
        type="button"
        class="result-close"
        data-result-action="close"
        aria-label="Close match result"
      >
        &times;
      </button>
    </div>

    <section class="result-hero">
      <div class="result-emblem" aria-hidden="true">
        ${escapeHtml(emblem)}
      </div>

      <h2 id="result-heading">
        ${escapeHtml(result.heading)}
      </h2>

      <p id="result-message">
        ${escapeHtml(result.message)}
      </p>

      <span class="result-reason">
        ${escapeHtml(result.reason)}
      </span>

      <small class="result-mode">
        ${escapeHtml(options.matchTitle)}
      </small>
    </section>

    <div class="result-players">
      ${playerCard("X")}

      <span class="result-versus">VS</span>

      ${playerCard("O")}
    </div>

    <section
      class="result-statistics"
      aria-label="Match statistics"
    >
      <div class="result-stat">
        <span>Marking moves</span>
        <strong>${stats.markingMoves}</strong>
      </div>

      <div class="result-stat">
        <span>Control selections</span>
        <strong>${stats.controlSelections}</strong>
      </div>

      <div class="result-stat">
        <span>Total actions</span>
        <strong>${stats.totalActions}</strong>
      </div>

      ${difficulty}
    </section>

    <section class="result-territory">
      <h3>Territory overview</h3>

      <div class="result-territory-bar">
        ${territory}
      </div>

      <div class="result-territory-stats">
        <div>
          <strong class="x">${stats.xBoards}</strong>
          <span>X claimed</span>
        </div>

        <div>
          <strong class="o">${stats.oBoards}</strong>
          <span>O claimed</span>
        </div>

        <div>
          <strong>${stats.drawnBoards}</strong>
          <span>Drawn</span>
        </div>

        <div>
          <strong>${stats.unfinishedBoards}</strong>
          <span>Unfinished</span>
        </div>
      </div>
    </section>

    <div class="result-actions">
      <button
        type="button"
        class="primary"
        data-result-action="again"
        autofocus
      >
        ${playAgainLabel}
      </button>

      <button
        type="button"
        class="action"
        data-result-action="review"
      >
        Review Match
      </button>

      <button
        type="button"
        class="action result-menu"
        data-result-action="menu"
      >
        Return to Main Menu
      </button>
    </div>
  `;

  resultDialog.onclick = (event) => {
    if (!(event.target instanceof Element)) {
      return;
    }

    const button =
      event.target.closest<HTMLButtonElement>(
        "button[data-result-action]",
      );

    if (!button) {
      return;
    }

    const action = button.dataset.resultAction;

    switch (action) {
      case "close":
        closeResultModal();
        break;

      case "again":
        closeResultModal();
        options.onPlayAgain();
        break;

      case "review":
        closeResultModal();
        options.onReviewMatch();
        break;

      case "menu":
        closeResultModal();
        options.onMainMenu();
        break;
    }
  };

  resultDialog.showModal();
}
