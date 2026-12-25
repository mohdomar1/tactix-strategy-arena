import type {
  TrainingProgressController,
  TrainingImportSource,
  TrainingImportReview,
  TrainingImportResult,
} from "./training-controller.js";
import type { TrainingJournalEntry } from "./training-journal.js";
import { lessons, puzzles } from "../shared/training.js";

const sources: TrainingImportSource[] = ["guest", "legacy", "unassigned"];
const sourceNames = {
  guest: "Guest progress",
  legacy: "Historical progress",
  unassigned: "Unassigned progress",
};

function recordTitle(id: string): string {
  const [kind, item] = id.split(":");
  if (kind === "lesson" || kind === "puzzle") {
    const catalog = kind === "lesson" ? lessons : puzzles;
    const record = catalog.find((entry) => entry.id === item);
    if (record && id === kind + ":" + record.id)
      return (kind === "lesson" ? "Lesson: " : "Puzzle: ") + record.title;
  }
  if (/^daily:\d{4}-\d{2}-\d{2}$/.test(id)) return "Daily challenge: " + item;
  return id;
}

function importFailure(reason: Extract<TrainingImportResult, { ok: false }>["reason"]): string {
  switch (reason) {
    case "account-changed": case "identity-unavailable": case "stale-review":
      return "Identity could not be confirmed for this selection. Review again after signing in or reconnecting.";
    case "source-changed": case "invalid-review": case "invalid-item": case "not-reviewed":
      return "The records changed or the selection was invalid. Review the source again.";
    case "storage-error": return "Local storage could not be updated. Check storage before retrying.";
    case "busy": return "Another import is running. Try again when it has finished.";
    case "confirmation-required": return "Explicit confirmation is required.";
    case "aborted": return "Import interrupted.";
  }
}

/** Account-bound review, explicit import, and independent journal recovery. */
export function createTrainingProgressManager(
  controller: TrainingProgressController,
  signal: AbortSignal,
  isReady: () => boolean,
  requestSync: () => void,
): { element: HTMLElement; refresh: () => void } {
  const element = document.createElement("section");
  element.className = "panel training-progress-manager";
  element.innerHTML = `<details data-progress-manager>
    <summary>Training Progress Manager</summary>
    <div class="training-manager-body">
      <p>Review progress preserved on this device. Nothing is imported automatically.</p>
      <p data-manager-identity role="status"></p>
      <dl class="training-manager-counts">
        <div><dt>Completed records</dt><dd data-manager-count="completed">—</dd></div>
        <div><dt>Pending uploads</dt><dd data-manager-count="pending">—</dd></div>
        <div><dt>Guest progress</dt><dd data-manager-count="guest">—</dd></div>
        <div><dt>Historical progress</dt><dd data-manager-count="legacy">—</dd></div>
        <div><dt>Unassigned progress</dt><dd data-manager-count="unassigned">—</dd></div>
        <div><dt>Interrupted entries</dt><dd data-manager-count="journal">—</dd></div>
      </dl>
      <p data-manager-notice role="status"></p>
      <div class="controls" data-manager-sources>
        <button type="button" data-import-source="guest">Review guest</button>
        <button type="button" data-import-source="legacy">Review historical</button>
        <button type="button" data-import-source="unassigned">Review unassigned</button>
        <button type="button" data-manager-sync>Sync pending uploads</button>
      </div>
      <section data-import-review hidden>
        <h3 data-import-heading tabindex="-1"></h3>
        <p data-import-destination></p>
        <p>Select records to copy. Existing completions are not uploaded again. The source remains unchanged.</p>
        <div class="controls">
          <button type="button" data-import-all>Select all eligible</button>
          <button type="button" data-import-none>Clear selection</button>
        </div>
        <div class="training-record-list" data-import-records></div>
        <p data-import-selected role="status"></p>
        <label class="training-confirm"><input type="checkbox" data-import-confirm> I confirm copying the selected records into the account shown above.</label>
        <div class="controls">
          <button type="button" data-import-submit disabled>Import selected</button>
          <button type="button" data-import-cancel>Cancel review</button>
        </div>
      </section>
      <section data-manager-recovery hidden>
        <h3>Recover interrupted completions</h3>
        <p>Recovery saves records to unassigned progress only. Import into an account requires a separate review and confirmation.</p>
        <div class="training-record-list" data-recovery-entries></div>
      </section>
      <p data-manager-feedback role="status"></p>
    </div>
  </details>`;

  const $ = <T extends HTMLElement = HTMLElement>(selector: string) =>
    element.querySelector<T>(selector)!;
  const details = $<HTMLDetailsElement>("details");
  const reviewPanel = $("[data-import-review]");
  const list = $("[data-import-records]");
  const confirm = $<HTMLInputElement>("[data-import-confirm]");
  const submit = $<HTMLButtonElement>("[data-import-submit]");
  const recovery = $("[data-manager-recovery]");
  const recoveryList = $("[data-recovery-entries]");
  let refreshing = false;
  let busy = false;
  let review: TrainingImportReview | null = null;
  let reviewKey = "";
  let recoveryKey = "";
  let feedback = "";
  let feedbackAccount: string | null = null;
  let selected = new Set<string>();
  let recoveryEntries: TrainingJournalEntry[] = [];
  let recoveryConfirmed = new Set<string>();

  function text(selector: string, value: string): void {
    const target = $(selector);
    if (target.textContent !== value) target.textContent = value;
  }
  function count(key: string, value: number | null): void {
    text(`[data-manager-count="${key}"]`, value === null ? "—" : String(value));
  }
  function setFeedback(value: string, accountKey: string | null = null): void {
    feedback = value;
    feedbackAccount = accountKey;
    text("[data-manager-feedback]", value);
  }
  function clearReview(): void {
    review = null;
    reviewKey = "";
    selected.clear();
    confirm.checked = false;
    reviewPanel.hidden = true;
    list.replaceChildren();
    submit.disabled = true;
  }
  function eligible(): string[] {
    return review?.records.filter((record) => !record.alreadyCompleted).map((record) => record.id) ?? [];
  }
  function updateSelection(): void {
    const available = eligible();
    for (const input of list.querySelectorAll<HTMLInputElement>("input")) {
      input.checked = selected.has(input.value);
      input.disabled = busy || !available.includes(input.value);
    }
    text("[data-import-selected]", `${selected.size} of ${available.length} eligible records selected`);
    confirm.disabled = busy || selected.size === 0;
    submit.disabled = busy || !review || selected.size === 0 || !confirm.checked || !isReady();
    $<HTMLButtonElement>("[data-import-all]").disabled = busy || available.length === 0;
    $<HTMLButtonElement>("[data-import-none]").disabled = busy || selected.size === 0;
    $<HTMLButtonElement>("[data-import-cancel]").disabled = busy;
  }
  function showReview(value: TrainingImportReview): void {
    clearReview();
    review = value;
    reviewKey = JSON.stringify(value);
    reviewPanel.hidden = false;
    text("[data-import-heading]", sourceNames[value.source]);
    text("[data-import-destination]", `Destination account: ${value.account.provider} · ${value.account.userId}`);
    for (const record of value.records) {
      const label = document.createElement("label");
      label.className = "training-record";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.value = record.id;
      input.disabled = record.alreadyCompleted;
      const description = document.createElement("span");
      description.textContent = recordTitle(record.id) + (record.alreadyCompleted ? " — Already completed" : "");
      label.append(input, description);
      list.append(label);
    }
    if (value.records.length === 0) list.textContent = "No preserved records in this source.";
    updateSelection();
  }
  function showRecovery(entries: TrainingJournalEntry[]): void {
    recoveryEntries = entries;
    const key = JSON.stringify(entries);
    if (key !== recoveryKey) {
      recoveryKey = key;
      recoveryConfirmed.clear();
      recoveryList.replaceChildren();
      for (const entry of entries) {
        const group = document.createElement("div");
        group.className = "training-recovery-entry";
        const records = document.createElement("p");
        records.textContent = entry.items.map(recordTitle).join(" · ");
        const label = document.createElement("label");
        label.className = "training-confirm";
        const check = document.createElement("input");
        check.type = "checkbox";
        check.dataset.recoveryConfirm = entry.id;
        label.append(check, " Save to unassigned progress");
        const button = document.createElement("button");
        button.className = "action";
        button.type = "button";
        button.dataset.recoveryEntry = entry.id;
        button.textContent = "Recover entry";
        group.append(records, label, button);
        recoveryList.append(group);
      }
    }
    recovery.hidden = entries.length === 0;
    for (const input of recoveryList.querySelectorAll<HTMLInputElement>("input")) {
      input.disabled = busy;
      input.checked = recoveryConfirmed.has(input.dataset.recoveryConfirm!);
    }
    for (const button of recoveryList.querySelectorAll<HTMLButtonElement>("button"))
      button.disabled = busy || !recoveryConfirmed.has(button.dataset.recoveryEntry!);
  }
  function refresh(): void {
    if (signal.aborted || refreshing) return;
    if (!details.open) {
      clearReview();
      showRecovery([]);
      if (!busy) setFeedback("");
      return;
    }
    refreshing = true;
    try {
      const snapshot = controller.getSnapshot();
      const ready = isReady() && !["idle", "loading", "disposed"].includes(snapshot.status);
      const known = ready && snapshot.identity.kind !== "unknown" && snapshot.status !== "storage-error";
      const account = known && snapshot.identity.kind === "account";
      const guest = known && snapshot.identity.kind === "guest";
      if (feedbackAccount && snapshot.status !== "loading" &&
          (snapshot.identity.kind !== "account" ||
           JSON.stringify(snapshot.identity.account) !== feedbackAccount)) setFeedback("");
      count("completed", known ? snapshot.completed.length : null);
      count("pending", account ? snapshot.pending.length : guest ? 0 : null);
      count("guest", guest ? snapshot.completed.length : null);
      count("legacy", ready && snapshot.status !== "storage-error" ? snapshot.legacyCount : null);
      count("unassigned", ready && snapshot.status !== "storage-error" ? snapshot.unassignedCount : null);
      count("journal", null);
      let notice = "";
      text("[data-manager-identity]", !ready ? "Checking training progress…" :
        account ? "Authenticated account · Local progress" :
        guest ? "Guest · Saved on this device" : "Training progress unavailable");
      const reviews = new Map<TrainingImportSource, TrainingImportReview>();
      for (const source of sources) {
        const result = account ? controller.getImportReview(source) : null;
        if (result?.ok) reviews.set(source, result.review);
        else if (account) notice = "Some preserved records could not be reviewed.";
      }
      const storageFailed = controller.getSnapshot().status === "storage-error";
      if (storageFailed) {
        reviews.clear();
        for (const key of ["completed", "pending", "guest", "legacy", "unassigned"]) count(key, null);
        text("[data-manager-identity]", "Training storage error");
      } else if (account) {
        for (const source of sources) count(source, reviews.get(source)?.records.length ?? null);
      } else if (guest) {
        notice = "Sign in to review records for account import.";
      } else if (ready) {
        notice = "Account import review is unavailable until identity and storage are ready.";
      }

      for (const source of sources)
        $<HTMLButtonElement>(`[data-import-source="${source}"]`).disabled = busy || !reviews.has(source);
      $<HTMLButtonElement>("[data-manager-sync]").disabled =
        busy || !account || storageFailed || snapshot.status === "syncing" || snapshot.pending.length === 0;

      if (review && !busy) {
        const current = reviews.get(review.source);
        if (!current || JSON.stringify(current) !== reviewKey) {
          clearReview();
          setFeedback("Review closed because identity or progress changed. Review the source again.");
        }
      }
      // Hide any account-specific list during an identity change, even while importing.
      if (!account || storageFailed) clearReview();
      if (review) updateSelection();
      if (ready && !storageFailed) {
        try {
          const entries = controller.getRecoverableEntries();
          count("journal", entries.length);
          showRecovery(entries);
        } catch {
          showRecovery([]);
          notice += (notice ? " " : "") + "Recovery journal could not be read.";
        }
      } else showRecovery([]);
      text("[data-manager-notice]", notice);
      text("[data-manager-feedback]", feedback);
    } finally {
      refreshing = false;
    }
  }
  async function importSelected(): Promise<void> {
    if (signal.aborted || busy || !isReady() || !review || submit.disabled) return;
    const captured = review;
    const ids = [...selected];
    const confirmed = confirm.checked;
    busy = true;
    setFeedback("Verifying account and saving selected records…");
    updateSelection();
    refresh();
    try {
      const result = await controller.importVerifiedProgress(captured, ids, confirmed);
      if (signal.aborted) return;
      clearReview();
      const identity = controller.getSnapshot().identity;
      if (result.ok) {
        if (identity.kind === "account" &&
            identity.account.userId === captured.account.userId &&
            identity.account.provider === captured.account.provider) {
          setFeedback(`${result.imported.length} records saved locally; ${result.skipped.length} already completed. ${result.pending ? "Pending uploads will be synchronized." : "No pending uploads."}`, JSON.stringify(captured.account));
          if (result.pending) requestSync();
        } else setFeedback("Import finished. Reopen the review for the current account.");
      } else setFeedback(importFailure(result.reason));
    } catch {
      if (!signal.aborted) {
        clearReview();
        setFeedback("Import could not finish. Review saved progress before retrying.");
      }
    } finally {
      busy = false;
      refresh();
    }
  }
  async function recoverEntry(id: string): Promise<void> {
    if (signal.aborted || busy || !isReady() || !recoveryConfirmed.has(id) ||
        !recoveryEntries.some((entry) => entry.id === id)) return;
    busy = true;
    recoveryConfirmed.delete(id);
    try {
      refresh();
      const result = await controller.recoverCompletionCoordinated(id);
      if (signal.aborted) return;
      clearReview();
      if (result.ok) setFeedback(result.recoveryPending
        ? "Saved to unassigned progress. Journal cleanup failed; the entry is still preserved."
        : `${result.recovered.length} records saved to unassigned progress. No account import was performed.`);
      else setFeedback(result.reason === "storage-error"
        ? "Recovery storage failed. The journal is preserved."
        : "This entry is unavailable or being processed. Refresh before trying again.");
    } catch {
      setFeedback("Recovery could not finish. Review the journal before retrying.");
    } finally {
      busy = false;
      refresh();
    }
  }
  details.addEventListener("toggle", refresh, { signal });
  element.addEventListener("change", (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || busy || !isReady()) return;
    if (list.contains(input) && eligible().includes(input.value)) {
      if (input.checked) selected.add(input.value);
      else selected.delete(input.value);
      confirm.checked = false;
    }
    if (input.dataset.recoveryConfirm) {
      if (input.checked) recoveryConfirmed.add(input.dataset.recoveryConfirm);
      else recoveryConfirmed.delete(input.dataset.recoveryConfirm);
      showRecovery(recoveryEntries);
    }
    updateSelection();
  }, { signal });
  element.addEventListener("click", (event) => {
    const button = event.target instanceof Element && event.target.closest<HTMLButtonElement>("button");
    if (!button || button.disabled || busy || signal.aborted || !isReady()) return;
    const source = button.dataset.importSource as TrainingImportSource | undefined;
    if (source && sources.includes(source)) {
      const result = controller.getImportReview(source);
      setFeedback("");
      if (result.ok) {
        showReview(result.review);
        $("[data-import-heading]").focus();
      } else { clearReview(); setFeedback("Review unavailable. Verify identity and storage first."); }
    } else if (button.hasAttribute("data-import-all")) {
      selected = new Set(eligible());
      confirm.checked = false;
      updateSelection();
    } else if (button.hasAttribute("data-import-none")) {
      selected.clear();
      confirm.checked = false;
      updateSelection();
    } else if (button.hasAttribute("data-import-submit")) {
      void importSelected();
    } else if (button.hasAttribute("data-import-cancel")) {
      const source = review?.source;
      clearReview();
      setFeedback("");
      if (source) $<HTMLButtonElement>(`[data-import-source="${source}"]`).focus();
    } else if (button.hasAttribute("data-manager-sync")) {
      requestSync();
    } else if (button.dataset.recoveryEntry) void recoverEntry(button.dataset.recoveryEntry);
  }, { signal });
  return { element, refresh };
}
