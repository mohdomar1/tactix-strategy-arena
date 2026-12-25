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
import {
  TrainingProgressController,
  type TrainingAttemptContext,
} from "./training-controller.js";
import { createTrainingProgressManager } from "./training-progress-manager.js";
import { createBrowserTrainingCoordination } from "./training-coordination.js";
import { TRAINING_JOURNAL_KEY } from "./training-journal.js";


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
  return `<section class="play-panel" aria-label="Position">${board(s, interactive)}<div class="board-caption"><strong>${esc(stateLabel(s))}</strong></div></section>`;
}


export function practice(
  root: HTMLElement,
  kind: string,
  params: URLSearchParams,
): () => void {
  const scope = new AbortController();

  const controller = new TrainingProgressController({
    coordination: createBrowserTrainingCoordination(),
    storage: {
      getItem(key) {
        return window.localStorage.getItem(key);
      },

      setItem(key, value) {
        window.localStorage.setItem(key, value);
      },
    },

    signal: scope.signal,

    onChange() {
      if (scope.signal.aborted) return;

      refreshChecks();
      refreshProgressStatus();
      refreshResetAvailability();
    },
  });

  let attempt: TrainingAttemptContext | null = null;

  let initializationFinished = false;

  let recording = false;
  let deferredTrainingStorage = false;

  let recordingFeedback = "";
  let feedbackGeneration = 0;

  let activeTrainingSync: Promise<void> | null = null;

  let lifecycleRefresh: Promise<void> | null = null;

  let lifecycleRefreshRequested = false;

  let lifecycleSyncRequested = false;

  const progressManager = createTrainingProgressManager(
    controller,
    scope.signal,
    () => initializationFinished && !recording && !lifecycleRefreshRequested,
    () => requestLifecycleRefresh(true),
  );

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
  const completed = (id: string) =>
    controller.isCompleted(id);
  const start = getPosition(item);
  let state = start,
    solved = false,
    hint = false,
    revealed = false,
    message = "";
  const route = tutorial ? "tutorial" : "puzzles";
  const itemLink = (id: string) => `#${route}?id=${encodeURIComponent(id)}`;
  function refreshChecks() {
    if (scope.signal.aborted) return;

    const snapshot = controller.getSnapshot();

    const progressAvailable =
      snapshot.identity.kind !== "unknown" &&
      snapshot.status !== "idle" &&
      snapshot.status !== "loading" &&
      snapshot.status !== "disposed";

    for (
      const el of root.querySelectorAll<HTMLElement>(
        "[data-progress]",
      )
    ) {
      const done =
        progressAvailable &&
        completed(el.dataset.progress!);

      const indicator = !progressAvailable
        ? "?"
        : done
          ? "✓"
          : "·";

      const label = !progressAvailable
        ? "Progress unavailable"
        : done
          ? "Completed"
          : "Available";

      if (el.textContent !== indicator) {
        el.textContent = indicator;
      }

      if (el.getAttribute("aria-label") !== label) {
        el.setAttribute("aria-label", label);
      }
    }

    const count = root.querySelector("[data-count]");

    if (count) {
      const text = progressAvailable
        ? `${catalog.filter(
            (x) =>
              completed(
                (tutorial ? "lesson:" : "puzzle:") +
                  x.id,
              ),
          ).length} of ${catalog.length} completed`
        : "Progress unavailable";

      if (count.textContent !== text) {
        count.textContent = text;
      }
    }

    const dailyStatus =
      root.querySelector<HTMLElement>(
        "[data-daily-progress]",
      );

    if (dailyStatus && isDaily) {
      const challengeDate = dailyId.slice(6);

      const text = !progressAvailable
        ? `Daily challenge (${challengeDate}) · Progress unavailable`
        : completed(dailyId)
          ? `Daily challenge (${challengeDate}) · Completed`
          : `Daily challenge (${challengeDate}) · Not completed`;

      if (dailyStatus.textContent !== text) {
        dailyStatus.textContent = text;
      }
    }
  }

  function refreshProgressStatus() {
    if (scope.signal.aborted) return;

    const element =
      root.querySelector<HTMLElement>(
        "[data-training-status]",
      );

    const reviewElement =
      root.querySelector<HTMLElement>(
        "[data-training-review]",
      );

    if (!element) return;

    const snapshot = controller.getSnapshot();

    let status: string;

    switch (snapshot.status) {
      case "idle":
      case "loading":
        status = "Checking training identity…";
        break;

      case "ready":
        status =
          snapshot.identity.kind === "guest"
            ? "Guest progress · Saved on this device"
            : snapshot.identity.kind === "account"
              ? "Account progress available"
              : "Training progress unavailable";
        break;

      case "syncing":
        status =
          "Synchronizing account progress…";
        break;

      case "pending":
        status =
          "Additional synchronization required.";
        break;

      case "offline":
        status =
          "Connection unavailable. Progress may require review or synchronization.";
        break;

      case "identity-unavailable":
        status =
          "Training identity unavailable. New completions may require review.";
        break;

      case "account-changed":
        status =
          "Account changed. Previous account progress has been hidden.";
        break;

      case "storage-error":
        status =
          "Training storage error. Check whether your completion was saved.";
        break;

      case "sync-error":
        status =
          snapshot.failure === "rate-limited"
            ? "Synchronization temporarily rate limited. Pending records are retained."
            : "Synchronization unsuccessful. Pending records are retained.";
        break;

      case "disposed":
        return;
    }

    // Pending records belong only to the currently
    // displayed account context.
    if (snapshot.identity.kind === "account") {
      if (snapshot.pending.length > 0) {
        status +=
          ` ${snapshot.pending.length} completion records awaiting synchronization.`;
      } else if (snapshot.status === "ready") {
        status += " · No pending uploads";
      }
    }

    if (element.textContent !== status) {
      element.textContent = status;
    }

    if (!reviewElement) return;

    const notices: string[] = [];

    if (snapshot.legacyCount > 0) {
      notices.push(
        `${snapshot.legacyCount} historical completion records preserved for review.`,
      );
    }

    if (snapshot.unassignedCount > 0) {
      notices.push(
        `${snapshot.unassignedCount} unassigned completion records preserved for review.`,
      );
    }

    try {
      const recoverable =
        controller.getRecoverableEntries();

      if (recoverable.length > 0) {
        notices.push(
          `${recoverable.length} interrupted completion entries preserved for recovery.`,
        );
      }

    } catch {
      notices.push(
        "Recovery journal could not be read.",
      );
    }

    const reviewText = notices.join(" ");

    if (reviewElement.textContent !== reviewText) {
      reviewElement.textContent = reviewText;
    }

    reviewElement.hidden = notices.length === 0;
  }

  function refreshRecordingFeedback() {
    if (scope.signal.aborted) return;

    const element =
      root.querySelector<HTMLElement>(
        "[data-recording-feedback]",
      );

    if (!element) return;

    if (element.textContent !== recordingFeedback) {
      element.textContent = recordingFeedback;
    }
  }

  /**
   * Prevent new training attempts from starting
   * while identity verification is in progress.
   */
  function canResetTraining(): boolean {
    if (
      scope.signal.aborted ||
      !initializationFinished ||
      recording
    ) {
      return false;
    }

    const snapshot = controller.getSnapshot();

    return (
      snapshot.status !== "idle" &&
      snapshot.status !== "loading" &&
      snapshot.status !== "disposed" &&
      !lifecycleRefreshRequested
    );
  }

  /**
   * Update reset availability without rebuilding
   * the current tactical position.
   */
  function refreshResetAvailability(): void {
    if (scope.signal.aborted) return;

    const reset =
      root.querySelector<HTMLButtonElement>(
        '[data-practice="reset"]',
      );

    if (reset) {
      reset.disabled = !canResetTraining();
    }
    progressManager.refresh();
  }

  /**
   * Track synchronization operations initiated
   * by this training page.
   */
  function synchronizeTraining(): Promise<void> {
    if (scope.signal.aborted) {
      return Promise.resolve();
    }

    if (activeTrainingSync) {
      return activeTrainingSync;
    }

    const task = controller.synchronize()
      .finally(() => {
        if (activeTrainingSync === task) {
          activeTrainingSync = null;
        }
      });

    activeTrainingSync = task;

    return task;
  }

  /**
   * Request a fresh identity check in response
   * to a browser lifecycle event.
   *
   * Events received during an active operation
   * are combined into a subsequent refresh.
   */
  function requestLifecycleRefresh(
    synchronize = true,
  ): void {
    if (scope.signal.aborted) return;

    lifecycleRefreshRequested = true;

    lifecycleSyncRequested =
      lifecycleSyncRequested || synchronize;

    refreshResetAvailability();

    // Preserve requests received during
    // initial training identity resolution.
    if (!initializationFinished) {
      return;
    }

    // The current operation will process
    // any newly queued refresh request.
    if (lifecycleRefresh) {
      return;
    }

    const task: Promise<void> = Promise.resolve()
      .then(async () => {
        while (
          !scope.signal.aborted &&
          lifecycleRefreshRequested
        ) {
          const shouldSynchronize =
  lifecycleSyncRequested ||
  activeTrainingSync !== null;

          lifecycleRefreshRequested = false;

          lifecycleSyncRequested = false;

          const previousSync =
            activeTrainingSync;

          const currentFeedbackGeneration =
            feedbackGeneration;

          try {
            // Verify ownership before displaying
            // refreshed account or guest progress.
            await controller.revalidateIdentity();

            if (scope.signal.aborted) return;

            // A newer event arrived while identity
            // verification was running.
            // Process that check before uploading.
            if (lifecycleRefreshRequested) {
              lifecycleSyncRequested =
                lifecycleSyncRequested ||
                shouldSynchronize;

              continue;
            }

            if (shouldSynchronize) {
              // The earlier synchronization may
              // have stopped during revalidation.
              if (previousSync) {
                try {
                  await previousSync;
                } catch {
                  // A previous failure must not
                  // prevent a fresh operation.
                }
              }

              if (scope.signal.aborted) return;

              if (lifecycleRefreshRequested) {
                lifecycleSyncRequested = true;

                continue;
              }

              // Only confirmed accounts are eligible.
              const snapshot =
                controller.getSnapshot();

              if (
                snapshot.identity.kind === "account"
              ) {
                await synchronizeTraining();
              }
            }

          } catch {
            if (
              !scope.signal.aborted &&
              currentFeedbackGeneration ===
                feedbackGeneration &&
              !recording
            ) {
              recordingFeedback =
                "Training progress refresh could not finish.";

              refreshRecordingFeedback();
            }

          } finally {
            if (!scope.signal.aborted) {
              refreshChecks();

              refreshProgressStatus();

              refreshRecordingFeedback();

              refreshResetAvailability();
            }
          }
        }
      })
      .finally(() => {
        if (lifecycleRefresh === task) {
          lifecycleRefresh = null;
        }

        // Handle an event received just before
        // the previous operation finished.
        if (
          !scope.signal.aborted &&
          lifecycleRefreshRequested
        ) {
          requestLifecycleRefresh(false);
        }
      });

    lifecycleRefresh = task;
  }

  async function recordCompletion() {
    if (
      scope.signal.aborted ||
      recording ||
      !attempt
    ) {
      return;
    }

    const ids = isDaily
      ? [progressId, dailyId]
      : [progressId];

    const completedAttempt = attempt;

    const currentFeedbackGeneration =
      ++feedbackGeneration;

    recording = true;

    recordingFeedback =
      "Saving training completion…";

    refreshRecordingFeedback();

    try {
      const result =
        await controller.recordVerifiedCompletion(
          ids,
          completedAttempt,
        );

      if (scope.signal.aborted) return;

      if (!result.ok) {
        recordingFeedback =
          result.reason === "storage-error"
            ? "Completion could not be finalized. Check recovery records or try again."
            : "Completion could not be recorded.";

        return;
      }

      switch (result.destination) {
        case "guest":
          recordingFeedback =
            "Completion saved on this device.";
          break;

        case "account":
          recordingFeedback =
            "Completion saved locally for your account.";
          break;

        case "unassigned":
          recordingFeedback =
            "Completion saved locally without account attribution. Review is required.";
          break;
      }

      if (result.recoveryPending) {
        recordingFeedback +=
          " Recovery journal cleanup is still required.";
      }

      if (result.pending) {
        void synchronizeTraining().catch(() => {
          if (
            scope.signal.aborted ||
            currentFeedbackGeneration !==
              feedbackGeneration
          ) {
            return;
          }

          recordingFeedback =
            "Completion saved locally, but synchronization could not finish.";

          refreshRecordingFeedback();
        });
      }

    } catch {
      if (!scope.signal.aborted) {
        recordingFeedback =
          "An unexpected recording error occurred. Check recovery records.";
      }

    } finally {
      recording = false;

      if (!scope.signal.aborted) {
        if (deferredTrainingStorage) {
          deferredTrainingStorage = false;
          requestLifecycleRefresh(false);
        }
        refreshChecks();
        refreshProgressStatus();
        refreshRecordingFeedback();

        refreshResetAvailability();
      }
    }
  }

  function render() {
    const index = catalog.indexOf(item),
      next = catalog[index + 1];
    root.innerHTML = `<header class="arena-head"><div><h1>${tutorial ? "Interactive tutorial" : isDaily ? "Daily puzzle" : "Tactical puzzles"}</h1></div>${tutorial ? '<a class="action" href="#puzzles">Puzzles</a>' : '<a class="action" href="#puzzles?daily=1">Daily puzzle</a>'}</header><div class="train-layout">${boardPanel(
  state,
  initializationFinished && !solved && !revealed,
)}<aside class="rail"><section class="panel"><div class="panel-head"><h2>${esc(item.title)}</h2></div><p>${esc(item.description)}</p><div class="controls">${solved || revealed ? btn(
  "Try again",
  "reset",
  !canResetTraining(),
) + (next ? `<a class="action" href="${itemLink(next.id)}">Next ${tutorial ? "lesson" : "puzzle"}</a>` : '<a class="action" href="#modes">Play a match</a>') : btn(
  hint ? "Hide hint" : "Show hint",
  "hint",
  !initializationFinished,
) + btn(
  "Show solution",
  "solution",
  !initializationFinished,
)}</div><p role="status">${esc(message)}</p>
<p data-recording-feedback role="status"></p>
<p data-training-status role="status"></p>
${isDaily ? '<p data-daily-progress></p>' : ""}
<p data-training-review hidden></p>${hint && !solved && !revealed ? `<p>${esc(item.hint)}</p>` : ""}</section><section class="panel"><div class="panel-head"><h2>${tutorial ? "Lessons" : "Puzzle library"}</h2><small data-count></small></div><nav class="item-list" aria-label="Choose ${tutorial ? "lesson" : "puzzle"}">${catalog.map((x) => `<a href="${itemLink(x.id)}" ${x.id === item.id ? 'aria-current="page"' : ""}><span data-progress="${tutorial ? "lesson:" : "puzzle:"}${esc(x.id)}"></span>${esc(x.title)}</a>`).join("")}</nav></section></aside></div>`;
    root.querySelector(".train-layout > .rail")?.append(progressManager.element);
    refreshChecks();
    refreshProgressStatus();
    refreshRecordingFeedback();
    refreshResetAvailability();
  }

  render();

  async function initializeTraining() {
    try {
      await controller.initialize();
    } catch {
      recordingFeedback =
        "Training progress could not be initialized.";
    }

    if (scope.signal.aborted) return;

    attempt = controller.beginAttempt();

    initializationFinished = true;

    render();

    if (lifecycleRefreshRequested) {
      requestLifecycleRefresh(true);

      return;
    }

    const initialFeedbackGeneration =
      feedbackGeneration;

    try {
      await synchronizeTraining();
    } catch {
      if (
        !scope.signal.aborted &&
        initialFeedbackGeneration ===
          feedbackGeneration
      ) {
        recordingFeedback =
          "Initial account synchronization could not finish.";

        refreshRecordingFeedback();
      }
    }

    if (!scope.signal.aborted) {
      refreshChecks();
      refreshProgressStatus();
    }
  }

  /**
   * Retry progress verification when the browser
   * reports that network connectivity has returned.
   */
  function handleTrainingOnline(): void {
    requestLifecycleRefresh(true);
  }

  /**
   * Recheck identity when the browser window
   * receives focus.
   */
  function handleTrainingFocus(): void {
    if (document.visibilityState === "visible") {
      requestLifecycleRefresh(true);
    }
  }

  /**
   * Recheck identity when returning to this tab.
   */
  function handleTrainingVisibility(): void {
    if (document.visibilityState === "visible") {
      requestLifecycleRefresh(true);
    }
  }

  /**
   * Reload training progress changed by
   * another browser tab.
   *
   * Do not trigger server synchronization
   * from storage events alone.
   */
  function handleTrainingStorage(
    event: StorageEvent,
  ): void {
    if (scope.signal.aborted) return;

    try {
      if (
        event.storageArea !== window.localStorage
      ) {
        return;
      }
    } catch {
      return;
    }

    if (
      event.key !== null &&
      !event.key.startsWith("tactix.training.")
    ) {
      return;
    }

    // Journal changes alone do not indicate identity changes. A concurrent
    // completion must not interrupt another tab's fresh ownership check.
    if (event.key === TRAINING_JOURNAL_KEY) {
      progressManager.refresh();
      return;
    }
    if (recording && event.key !== null) {
      deferredTrainingStorage = true;
      return;
    }
    requestLifecycleRefresh(false);
  }

  window.addEventListener(
    "online",
    handleTrainingOnline,
    {
      signal: scope.signal,
    },
  );

  window.addEventListener(
    "focus",
    handleTrainingFocus,
    {
      signal: scope.signal,
    },
  );

  document.addEventListener(
    "visibilitychange",
    handleTrainingVisibility,
    {
      signal: scope.signal,
    },
  );

  window.addEventListener(
    "storage",
    handleTrainingStorage,
    {
      signal: scope.signal,
    },
  );

  void initializeTraining();

  root.addEventListener(
    "click",
    (e) => {
      if (!(e.target instanceof Element)) return;
      if (
        scope.signal.aborted ||
        !initializationFinished
      ) {
        return;
      }
      const control =
        e.target.closest<HTMLButtonElement>("[data-practice]")?.dataset
          .practice;
      if (control === "reset") {
        if (!canResetTraining()) return;

        feedbackGeneration++;

        attempt = controller.beginAttempt();

        state = start;

        solved = revealed = hint = false;

        message = "";

        recordingFeedback = "";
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
