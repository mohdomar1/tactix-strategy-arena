import {
  actorToAct,
  applyAction,
  finishGame,
  isAction,
  newGame,
} from "../shared/engine.js";
import type { Player, State } from "../shared/engine.js";
import { chooseAction, explainAction } from "../shared/ai.js";
import {
  dailyPuzzle,
  getPosition,
  isSolution,
  lessons,
  puzzles,
} from "../shared/training.js";
import { board, boardAction, describe, esc } from "./board.js";

const deviceKey = "tactix.training.completed.v1";
function deviceProgress(): Set<string> {
  try {
    const saved = JSON.parse(localStorage.getItem(deviceKey) || "[]");
    return new Set(
      Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : [],
    );
  } catch {
    return new Set();
  }
}
function stateLabel(s: State): string {
  if (s.outcome) return s.outcome.winner ? `${s.outcome.winner} wins` : "Draw";
  if (s.controller)
    return `${s.controller} chooses the board for ${s.nextMarkPlayer}`;
  return s.forcedBoard === null
    ? `${s.nextMarkPlayer} may play in any open board`
    : `${s.nextMarkPlayer} to mark board ${s.forcedBoard + 1}`;
}
const btn = (label: string, command: string, disabled = false) =>
  `<button type="button" data-practice="${command}" ${disabled ? "disabled" : ""}>${esc(label)}</button>`;
function boardPanel(s: State, interactive: boolean): string {
  return `<section class="play-panel" aria-label="Position"><div class="board-wrap">${board(s, interactive)}</div><div class="board-caption"><strong>${esc(stateLabel(s))}</strong></div></section>`;
}
export function practice(
  root: HTMLElement,
  kind: string,
  params: URLSearchParams,
): () => void {
  const scope = new AbortController();
  const tutorial = kind === "tutorial" || kind === "learn" || kind === "how";
  const catalog = tutorial ? lessons : puzzles;
  const date = new Date();
  const daily = dailyPuzzle(date);
  const isDaily =
    !tutorial &&
    (kind === "daily" ||
      (!params.has("id") && !params.has("item")) ||
      params.has("daily") ||
      params.get("id") === "daily");
  const item = isDaily
    ? daily
    : catalog.find((x) => x.id === (params.get("id") || params.get("item"))) ||
      catalog[0];
  const progressId = (tutorial ? "lesson:" : "puzzle:") + item.id;
  const dailyId = "daily:" + date.toISOString().slice(0, 10);
  const saved = deviceProgress();
  const accountDone = new Set<string>();
  const completed = (id: string) => saved.has(id) || accountDone.has(id);
  const start = getPosition(item);
  let state = start,
    solved = false,
    hint = false,
    revealed = false,
    message = "";
  const route = tutorial ? "tutorial" : "puzzles";
  const itemLink = (id: string) => `#${route}?id=${encodeURIComponent(id)}`;
  function refreshChecks() {
    for (const el of root.querySelectorAll<HTMLElement>("[data-progress]")) {
      const done = completed(el.dataset.progress!);
      el.textContent = done ? "✓" : "·";
      el.setAttribute("aria-label", done ? "Completed" : "Available");
    }
    const count = root.querySelector("[data-count]");
    if (count)
      count.textContent = `${catalog.filter((x) => completed((tutorial ? "lesson:" : "puzzle:") + x.id)).length} of ${catalog.length} completed`;
  }
  async function recordCompletion() {
    const ids = isDaily ? [progressId, dailyId] : [progressId];
    for (const id of ids) saved.add(id);
    try {
      localStorage.setItem(deviceKey, JSON.stringify([...saved]));
    } catch {
      /* Storage is optional. */
    }
    refreshChecks();
    try {
      for (const id of ids) {
        const res = await fetch("/api/training", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id }),
          signal: scope.signal,
        });
        if (!res.ok) break;
      }
    } catch {
      /* Guest and offline progress stays on this device. */
    }
  }
  function render() {
    const index = catalog.indexOf(item),
      next = catalog[index + 1];
    root.innerHTML = `<header class="arena-head"><div><h1>${tutorial ? "Interactive tutorial" : isDaily ? "Daily puzzle" : "Tactical puzzles"}</h1></div>${tutorial ? '<a class="action" href="#puzzles">Puzzles</a>' : '<a class="action" href="#puzzles?daily=1">Daily puzzle</a>'}</header><div class="train-layout">${boardPanel(state, !solved && !revealed)}<aside class="rail"><section class="panel"><div class="panel-head"><h2>${esc(item.title)}</h2></div><p>${esc(item.description)}</p><div class="controls">${solved || revealed ? btn("Try again", "reset") + (next ? `<a class="action" href="${itemLink(next.id)}">Next ${tutorial ? "lesson" : "puzzle"}</a>` : '<a class="action" href="#modes">Play a match</a>') : btn(hint ? "Hide hint" : "Show hint", "hint") + btn("Show solution", "solution")}</div><p role="status">${esc(message)}</p>${hint && !solved && !revealed ? `<p>${esc(item.hint)}</p>` : ""}</section><section class="panel"><div class="panel-head"><h2>${tutorial ? "Lessons" : "Puzzle library"}</h2><small data-count></small></div><nav class="item-list" aria-label="Choose ${tutorial ? "lesson" : "puzzle"}">${catalog.map((x) => `<a href="${itemLink(x.id)}" ${x.id === item.id ? 'aria-current="page"' : ""}><span data-progress="${tutorial ? "lesson:" : "puzzle:"}${esc(x.id)}"></span>${esc(x.title)}</a>`).join("")}</nav></section></aside></div>`;
    refreshChecks();
  }
  render();
  void fetch("/api/training", { cache: "no-store", signal: scope.signal })
    .then(async (r) => {
      if (!r.ok || scope.signal.aborted) return;
      const data = await r.json();
      if (!scope.signal.aborted && Array.isArray(data.completed)) {
        for (const id of data.completed)
          if (typeof id === "string") accountDone.add(id);
        refreshChecks();
      }
    })
    .catch(() => {});
  root.addEventListener(
    "click",
    (e) => {
      if (!(e.target instanceof Element)) return;
      const control =
        e.target.closest<HTMLButtonElement>("[data-practice]")?.dataset
          .practice;
      if (control === "reset") {
        state = start;
        solved = revealed = hint = false;
        message = "";
      } else if (control === "hint") {
        hint = !hint;
      } else if (control === "solution") {
        const action = item.solutions[0];
        state = applyAction(start, actorToAct(start), action);
        revealed = true;
        message = `${describe(action)}. ${item.explanation}`;
      } else {
        if (solved || revealed) return;
        const action = boardAction(e.target);
        if (!action) return;
        const next = applyAction(start, actorToAct(start), action);
        if (!isSolution(item, action))
          message = `${describe(action)} is legal. Try another choice to reach the objective.`;
        else {
          state = next;
          solved = true;
          message = `Solved. ${item.explanation}`;
          void recordCompletion();
        }
      }
      render();
      root
        .querySelector<HTMLElement>(
          '[data-practice="' + (solved || revealed ? "reset" : "hint") + '"]',
        )
        ?.focus({ preventScroll: true });
    },
    { signal: scope.signal },
  );
  return () => scope.abort();
}

interface ReplayStep {
  state: State;
  label: string;
}
function replaySteps(record: any): ReplayStep[] {
  const online = Array.isArray(record?.events);
  if (online && record.status !== "finished")
    throw new Error("Analysis is available after the match ends.");
  if (!online && !record?.final?.outcome)
    throw new Error("This game has no recorded result.");
  const first = online ? "X" : record.initial?.nextMarkPlayer;
  if (first !== "X" && first !== "O")
    throw new Error("The recorded opening player is missing.");
  const initial = newGame(first);
  const steps: ReplayStep[] = [{ state: initial, label: "Opening position" }];
  const entries = online ? record.events : record.actions;
  if (!Array.isArray(entries))
    throw new Error("No recorded actions are available.");
  for (const event of entries) {
    if (online && event?.type !== "mark" && event?.type !== "select") continue;
    const action =
      online && event.type === "select"
        ? { type: "select", board: event.board }
        : online
          ? { type: "mark", board: event.board, cell: event.cell }
          : event;
    if (!isAction(action))
      throw new Error("An action in this replay is invalid.");
    const last = steps[steps.length - 1].state;
    const who: Player = online ? event.actor : actorToAct(last);
    steps.push({
      state: applyAction(last, who, action),
      label: `${who} · ${describe(action)}`,
    });
  }
  const outcome = (online ? record.state : record.final)?.outcome;
  if (
    !outcome ||
    (outcome.winner !== null &&
      outcome.winner !== "X" &&
      outcome.winner !== "O") ||
    typeof outcome.reason !== "string"
  )
    throw new Error("The match result is missing.");
  const last = steps[steps.length - 1];
  if (!last.state.outcome) {
    const state = finishGame(last.state, outcome.winner, outcome.reason);
    steps.push({
      state,
      label: `${stateLabel(state)} · ${outcome.reason.replaceAll("_", " ")}`,
    });
  }
  return steps;
}
export function replay(root: HTMLElement, record: any): () => void {
  const scope = new AbortController();
  let index = 0,
    analysis = "";
  let steps: ReplayStep[];
  try {
    steps = replaySteps(record);
  } catch (error) {
    root.innerHTML = `<section class="panel"><h1>Replay unavailable</h1><p>${esc(error instanceof Error ? error.message : "Unable to read the match.")}</p><a class="action" href="#history">Match history</a></section>`;
    return () => scope.abort();
  }
  const end = steps.length - 1;
  function render() {
    const step = steps[index];
    root.innerHTML = `<header class="arena-head"><div><h1>Match replay</h1></div><a href="#history" class="action">Match history</a></header><div class="train-layout">${boardPanel(step.state, false)}<aside class="rail"><section class="panel"><div class="panel-head"><h2>Playback</h2><small>${index} / ${end}</small></div><p aria-live="polite">${esc(step.label)}</p><label>Position <input aria-label="Replay position" data-replay-position type="range" min="0" max="${end}" value="${index}"></label><div class="controls">${btn("Start", "start", index === 0)}${btn("Previous", "back", index === 0)}${btn("Next", "forward", index === end)}${btn("End", "end", index === end)}</div></section><section class="panel"><div class="panel-head"><h2>Position analysis</h2></div>${step.state.outcome ? `<p>${esc(stateLabel(step.state))} · ${esc(step.state.outcome.reason.replaceAll("_", " "))}</p>` : `<div class="controls">${btn("Suggest a move", "analyze")}</div>`}<p role="status">${esc(analysis)}</p></section></aside></div>`;
  }
  render();
  root.addEventListener(
    "click",
    (e) => {
      if (!(e.target instanceof Element)) return;
      const cmd =
        e.target.closest<HTMLButtonElement>("[data-practice]")?.dataset
          .practice;
      if (!cmd) return;
      analysis = "";
      if (cmd === "analyze") {
        const s = steps[index].state;
        if (!s.outcome) {
          const a = chooseAction(s, 3, { budgetMs: 60, maxNodes: 700 });
          analysis = `${actorToAct(s)} · ${describe(a)}. ${explainAction(s, a)}`;
        }
      } else
        index =
          cmd === "start"
            ? 0
            : cmd === "end"
              ? end
              : Math.max(
                  0,
                  Math.min(end, index + (cmd === "forward" ? 1 : -1)),
                );
      render();
      const next =
        root.querySelector<HTMLButtonElement>(
          `button[data-practice="${cmd}"]:enabled`,
        ) ||
        root.querySelector<HTMLButtonElement>("button[data-practice]:enabled");
      next?.focus({ preventScroll: true });
    },
    { signal: scope.signal },
  );
  root.addEventListener(
    "input",
    (e) => {
      if (
        !(e.target instanceof HTMLInputElement) ||
        !e.target.hasAttribute("data-replay-position")
      )
        return;
      index = Math.max(0, Math.min(end, e.target.valueAsNumber));
      analysis = "";
      render();
      root
        .querySelector<HTMLInputElement>("[data-replay-position]")
        ?.focus({ preventScroll: true });
    },
    { signal: scope.signal },
  );
  return () => scope.abort();
}
