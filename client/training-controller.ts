
import {
  resolveTrainingIdentity,
  sameTrainingAccount,
  type TrainingIdentityState,
} from "./training-identity.js";

import {
  TrainingProgressStore,
  normalizeTrainingIds,
  isTrainingId,
  type TrainingStorage,
  type TrainingProgress,
  type TrainingAccount,
} from "./training-progress.js";

import {
  createAccountTrainingApi,
  type AccountTrainingApi,
  type TrainingApiFailureReason,
} from "./training-api.js";

import {
  TrainingCompletionJournal,
  type TrainingJournalEntry,
} from "./training-journal.js";

import type { TrainingCoordination } from "./training-coordination.js";

// ============================================================
// Controller types
// ============================================================

export type TrainingControllerStatus =
  | "idle"
  | "loading"
  | "ready"
  | "syncing"
  | "pending"
  | "offline"
  | "identity-unavailable"
  | "account-changed"
  | "storage-error"
  | "sync-error"
  | "disposed";

export interface TrainingControllerSnapshot {
  identity: TrainingIdentityState;
  status: TrainingControllerStatus;
  completed: string[];
  pending: string[];
  legacyCount: number;
  unassignedCount: number;
  failure: TrainingApiFailureReason | null;
}

export type TrainingRecordResult =
  | {
      ok: true;
      pending: boolean;
    }
  | {
      ok: false;
      reason:
        | "aborted"
        | "not-ready"
        | "identity-unavailable"
        | "invalid-item"
        | "storage-error";
    };

export type VerifiedTrainingRecordResult =

  | {
      ok: true;
      destination:
        | "guest"
        | "account"
        | "unassigned";
      pending: boolean;

      // Destination write succeeded, but
      // temporary journal cleanup failed.
      recoveryPending?: boolean;
    }

  | {
      ok: false;
      reason:
        | "aborted"
        | "invalid-item"
        | "storage-error";
    };

export type TrainingRecoveryResult =
  | {
      ok: true;
      destination: "unassigned";
      pending: false;
      recovered: string[];
      recoveryPending?: boolean;
    }
  | {
      ok: false;
      reason:
        | "aborted"
        | "not-found"
        | "busy"
        | "storage-error";
    };

// ============================================================
// Explicit progress import types
// ============================================================

export type TrainingImportSource =
  | "guest"
  | "legacy"
  | "unassigned";

/** A source completion and its current account status. */
export interface TrainingImportRecord {
  readonly id: string;
  readonly alreadyCompleted: boolean;
}

/** Bind a review to the account and identity generation. */
export interface TrainingImportReview {
  readonly source: TrainingImportSource;
  readonly account: TrainingAccount;
  readonly generation: number;
  readonly records: readonly TrainingImportRecord[];
}

export type TrainingImportReviewResult =
  | {
      ok: true;
      review: TrainingImportReview;
    }
  | {
      ok: false;
      reason:
        | "aborted"
        | "not-ready"
        | "identity-unavailable"
        | "authentication-required"
        | "invalid-source"
        | "storage-error";
    };

/** Result of an explicitly confirmed, locally persisted import. */
export type TrainingImportResult =
  | {
      ok: true;
      imported: string[];
      skipped: string[];
      pending: boolean;
    }
  | {
      ok: false;
      reason:
        | "aborted"
        | "busy"
        | "confirmation-required"
        | "invalid-review"
        | "stale-review"
        | "invalid-item"
        | "not-reviewed"
        | "source-changed"
        | "identity-unavailable"
        | "account-changed"
        | "storage-error";
    };

/**
 * Identity context captured when a training
 * attempt begins.
 */
export interface TrainingAttemptContext {
  readonly generation: number;
  readonly identity: TrainingIdentityState;
}

export interface TrainingControllerOptions {
  storage: TrainingStorage;
  /** Required for shared browser storage; omit only for isolated synchronous stores. */
  coordination?: TrainingCoordination;
  signal: AbortSignal;
  api?: AccountTrainingApi;

  resolveIdentity?: (
    signal: AbortSignal,
  ) => Promise<TrainingIdentityState>;

  onChange?: (
    snapshot: TrainingControllerSnapshot,
  ) => void;
}

/**
 * Maximum number of completion submissions
 * during one synchronization pass.
 *
 * Remaining records stay safely in storage
 * for the next synchronization operation.
 */
export const MAX_TRAINING_SYNC_SUBMISSIONS = 25;

/**
 * Journal entries currently being processed
 * within this JavaScript application runtime.
 *
 * Shared across controller instances so that
 * route navigation cannot immediately recover
 * an entry still being finalized.
 */
const activeTrainingJournalEntries =
  new Set<string>();

function emptyProgress(): TrainingProgress {
  return {
    version: 2,
    completed: [],
    pending: [],
  };
}

// ============================================================
// Training progress controller
// ============================================================

export class TrainingProgressController {
  private readonly store: TrainingProgressStore;
  private readonly coordination?: TrainingCoordination;

  private readonly journal: TrainingCompletionJournal;

  private readonly api: AccountTrainingApi;

  private readonly signal: AbortSignal;

  private readonly resolveIdentity: (
    signal: AbortSignal,
  ) => Promise<TrainingIdentityState>;

  private readonly onChange?:
    TrainingControllerOptions["onChange"];

  private identity: TrainingIdentityState = {
    kind: "unknown",
    reason: "invalid",
  };

  private status: TrainingControllerStatus = "idle";

  private progress: TrainingProgress = emptyProgress();

  private legacyCount = 0;

  private unassignedCount = 0;

  private failure: TrainingApiFailureReason | null = null;

  private initialized = false;

  private initialization: Promise<void> | null = null;

  private synchronization: Promise<void> | null = null;

  private synchronizationGeneration: number | null = null;

  private identityGeneration = 0;

  private readonly trainingAttempts =
    new WeakMap<
      TrainingAttemptContext,
      TrainingAttemptContext
    >();

  private readonly importReviews =
    new WeakMap<TrainingImportReview, TrainingImportReview>();

  private importInProgress = false;

  private identityRefresh: Promise<void> | null = null;

  private identityRefreshMode:
    | "forced"
    | "revalidation"
    | null = null;

  constructor(options: TrainingControllerOptions) {
    this.coordination = options.coordination;
    this.store = new TrainingProgressStore(
      options.storage,
    );

    this.journal = new TrainingCompletionJournal(
      options.storage,
    );

    this.signal = options.signal;

    this.api =
      options.api ??
      createAccountTrainingApi(this.signal);

    this.resolveIdentity =
      options.resolveIdentity ??
      resolveTrainingIdentity;

    this.onChange = options.onChange;
  }

  // ==========================================================
  // Snapshot and status
  // ==========================================================

  getSnapshot(): TrainingControllerSnapshot {
    return {
      identity: structuredClone(this.identity),

      status: this.signal.aborted
        ? "disposed"
        : this.status,

      completed: this.signal.aborted
        ? []
        : [...this.progress.completed],

      pending: this.signal.aborted
        ? []
        : [...this.progress.pending],

      legacyCount: this.legacyCount,

      unassignedCount: this.unassignedCount,

      failure: this.failure,
    };
  }

  isCompleted(id: string): boolean {
    return (
      !this.signal.aborted &&
      this.progress.completed.includes(id)
    );
  }

  /** Execute only synchronous storage work under the origin-wide write lock. */
  private withWrite<T>(operation: () => T): T | Promise<T> {
    return this.coordination ? this.coordination.write(operation) : operation();
  }

  private notify(): void {
    if (this.signal.aborted) return;

    this.onChange?.(this.getSnapshot());
  }

  private setStatus(
    status: TrainingControllerStatus,
  ): void {
    if (this.signal.aborted) return;

    this.status = status;

    this.notify();
  }

  private storageFailure(): void {
    this.setStatus("storage-error");
  }

  /**
   * Verify that an asynchronous synchronization
   * operation still belongs to the current identity.
   */
  private isCurrentAccount(
    account: TrainingAccount,
    generation: number,
  ): boolean {
    return (
      !this.signal.aborted &&
      this.initialized &&
      !this.identityRefresh &&
      this.identityGeneration === generation &&
      this.identity.kind === "account" &&
      sameTrainingAccount(
        this.identity.account,
        account,
      )
    );
  }

  /**
   * Compare confirmed identities without treating
   * unknown identity as a verified player.
   */
  private sameConfirmedIdentity(
    first: TrainingIdentityState,
    second: TrainingIdentityState,
  ): boolean {
    if (
      first.kind === "account" &&
      second.kind === "account"
    ) {
      return sameTrainingAccount(
        first.account,
        second.account,
      );
    }

    if (
      first.kind === "guest" &&
      second.kind === "guest"
    ) {
      return (
        first.identity.provider ===
        second.identity.provider
      );
    }

    return false;
  }

  /**
   * Capture the current identity when a new
   * training attempt begins.
   */
  beginAttempt(): TrainingAttemptContext {
    const context: TrainingAttemptContext = {
      generation: this.identityGeneration,

      identity:
        this.signal.aborted ||
        !this.initialized ||
        this.identityRefresh
          ? {
              kind: "unknown",
              reason: "invalid",
            }
          : structuredClone(this.identity),
    };

    this.trainingAttempts.set(
      context,
      structuredClone(context),
    );

    return context;
  }

  /**
   * Check whether an attempt still belongs
   * to the current confirmed identity.
   */
  private isCurrentAttempt(
    attempt: TrainingAttemptContext,
  ): boolean {
    const original =
      this.trainingAttempts.get(attempt);

    if (!original) {
      return false;
    }

    return (
      !this.signal.aborted &&
      this.initialized &&
      !this.identityRefresh &&
      original.generation ===
        this.identityGeneration &&
      this.sameConfirmedIdentity(
        original.identity,
        this.identity,
      )
    );
  }

  /** Validate an explicit progress import source. */
  private isImportSource(
    source: unknown,
  ): source is TrainingImportSource {
    return (
      source === "guest" ||
      source === "legacy" ||
      source === "unassigned"
    );
  }

  /** Read completion identifiers from the selected source. */
  private readImportSource(
    source: TrainingImportSource,
  ): string[] {
    switch (source) {
      case "guest":
        return this.store.getGuest().completed;
      case "legacy":
        return this.store.getLegacy().completed;
      case "unassigned":
        return this.store.getUnassigned().completed;
    }
  }

  /**
   * Preserve a completion without assigning
   * ownership to any authenticated account.
   */
  private saveUnassignedCompletion(
    ids: readonly string[],
  ): VerifiedTrainingRecordResult {
    try {
      const saved =
        this.store.recordUnassigned(ids);

      this.unassignedCount =
        saved.completed.length;

      this.notify();

      return {
        ok: true,
        destination: "unassigned",
        pending: false,
      };
    } catch {
      this.storageFailure();

      return {
        ok: false,
        reason: "storage-error",
      };
    }
  }

  // ==========================================================
  // Initialization
  // ==========================================================

  initialize(): Promise<void> {
    if (this.signal.aborted) {
      return Promise.resolve();
    }

    if (this.initialization) {
      return this.initialization;
    }

    if (this.identityRefresh) {
      return this.identityRefresh;
    }

    if (this.initialized) {
      return Promise.resolve();
    }

    const task = this.refreshIdentity()
      .finally(() => {
        this.initialization = null;
      });

    this.initialization = task;

    return task;
  }

  /**
   * Force a fresh identity check.
   *
   * Immediately invalidate previous attempts
   * and hide previously displayed progress.
   *
   * A forced refresh supersedes an outstanding
   * routine identity revalidation.
   */
  refreshIdentity(): Promise<void> {
    if (this.signal.aborted) {
      return Promise.resolve();
    }

    if (
      this.identityRefresh &&
      this.identityRefreshMode === "forced"
    ) {
      return this.identityRefresh;
    }

    return this.startIdentityRefresh();
  }

  /**
   * Revalidate the current identity without
   * unnecessarily invalidating an attempt
   * belonging to the same confirmed identity.
   */
  revalidateIdentity(): Promise<void> {
    if (this.signal.aborted) {
      return Promise.resolve();
    }

    if (this.identityRefresh) {
      return this.identityRefresh;
    }

    // Without an established identity, there
    // is no confirmed generation to preserve.
    if (
      !this.initialized ||
      this.identity.kind === "unknown"
    ) {
      return this.refreshIdentity();
    }

    const previousIdentity =
      structuredClone(this.identity);

    return this.startIdentityRefresh(
      previousIdentity,
    );
  }

  /**
   * Coordinate forced refresh and routine
   * identity revalidation.
   */
  private startIdentityRefresh(
    previousIdentity?: TrainingIdentityState,
  ): Promise<void> {
    const generation =
      previousIdentity === undefined
        ? ++this.identityGeneration
        : this.identityGeneration;

    // Hide progress until ownership has
    // been established again.
    this.identity = {
      kind: "unknown",
      reason: "invalid",
    };

    this.progress = emptyProgress();
    this.initialized = false;
    this.failure = null;

    const task: Promise<void> = Promise.resolve()
      .then(() =>
        this.refreshIdentityInternal(
          generation,
          previousIdentity,
        ),
      )
      .finally(() => {
        // An outdated revalidation must never
        // clear a newer forced refresh.
        if (this.identityRefresh === task) {
          this.identityRefresh = null;
          this.identityRefreshMode = null;
        }
      });

    this.identityRefresh = task;

    this.identityRefreshMode =
      previousIdentity === undefined
        ? "forced"
        : "revalidation";

    this.setStatus("loading");

    return task;
  }

  private async refreshIdentityInternal(
    generation: number,
    previousIdentity?: TrainingIdentityState,
  ): Promise<void> {
    if (
      this.signal.aborted ||
      generation !== this.identityGeneration
    ) {
      return;
    }

    let identity: TrainingIdentityState;

    try {
      identity = await this.resolveIdentity(
        this.signal,
      );
    } catch {
      identity = {
        kind: "unknown",
        reason: "network",
      };
    }

    try {
      await this.withWrite(() => {
        // A newer forced refresh may have
        // superseded this operation.
        if (
          this.signal.aborted ||
          generation !== this.identityGeneration
        ) {
          return;
        }

        // Preserve attempt ownership only when
        // the previously confirmed identity and
        // freshly resolved identity match.
        const preserveGeneration =
          previousIdentity !== undefined &&
          this.sameConfirmedIdentity(
            previousIdentity,
            identity,
          );

        if (
          previousIdentity !== undefined &&
          !preserveGeneration
        ) {
          this.identityGeneration++;
        }

        try {
          const legacy = this.store.migrateLegacy();

          this.legacyCount =
            legacy.completed.length;

          this.unassignedCount =
            this.store.getUnassigned()
              .completed.length;

          let progress = emptyProgress();

          if (identity.kind === "guest") {
            progress = this.store.getGuest();

          } else if (identity.kind === "account") {
            progress = this.store.getAccount(
              identity.account,
            );
          }

          this.identity = structuredClone(identity);

          this.progress = progress;

          this.initialized = true;

        } catch {
          // Storage failure must not restore
          // previously trusted attempt ownership.
          if (
            previousIdentity !== undefined &&
            preserveGeneration
          ) {
            this.identityGeneration++;
          }

          this.identity = {
            kind: "unknown",
            reason: "invalid",
          };

          this.progress = emptyProgress();

          this.initialized = false;

          this.storageFailure();

          return;
        }

        if (identity.kind === "unknown") {
          this.setStatus(
            identity.reason === "network"
              ? "offline"
              : "identity-unavailable",
          );

          return;
        }

        this.setStatus("ready");
      });
    } catch {
      if (!this.signal.aborted && generation === this.identityGeneration) {
        this.identityGeneration++;
        this.identity = { kind: "unknown", reason: "invalid" };
        this.progress = emptyProgress();
        this.initialized = false;
        this.storageFailure();
      }
    }
  }

  // ==========================================================
  // Local completion recording
  // ==========================================================

  recordCompletion(ids: readonly string[]): TrainingRecordResult {
    if (this.coordination) return { ok: false, reason: "storage-error" };
    return this.recordCompletionUnlocked(ids);
  }

  private recordCompletionUnlocked(
    ids: readonly string[],
  ): TrainingRecordResult {
    if (this.signal.aborted) {
      return {
        ok: false,
        reason: "aborted",
      };
    }


if (!this.initialized) {
  return {
    ok: false,
    reason:
      this.identity.kind === "unknown" &&
      (
        this.status === "account-changed" ||
        this.status === "identity-unavailable"
      )
        ? "identity-unavailable"
        : "not-ready",
  };
}


    if (
      ids.length === 0 ||
      !ids.every(isTrainingId)
    ) {
      return {
        ok: false,
        reason: "invalid-item",
      };
    }

    if (this.identity.kind === "unknown") {
      return {
        ok: false,
        reason: "identity-unavailable",
      };
    }

    const validIds = normalizeTrainingIds(ids);

    try {
      if (this.identity.kind === "guest") {
        this.progress = this.store.recordGuest(
          validIds,
        );

        this.setStatus("ready");

        return {
          ok: true,
          pending: false,
        };
      }

      const account = this.identity.account;

      this.progress = this.store.recordAccount(
        account,
        validIds,
      );

      this.notify();

      return {
        ok: true,
        pending: true,
      };
    } catch {
      this.storageFailure();

      return {
        ok: false,
        reason: "storage-error",
      };
    }
  }

  // ==========================================================
  // Explicit training progress review
  // ==========================================================

  /**
   * Review preserved completion records for the currently
   * established account. No imports, storage writes or network
   * requests are performed by this method.
   */
  getImportReview(
    source: TrainingImportSource,
  ): TrainingImportReviewResult {
    if (this.signal.aborted) {
      return { ok: false, reason: "aborted" };
    }

    if (!this.isImportSource(source)) {
      return { ok: false, reason: "invalid-source" };
    }

    if (
      this.identityRefresh ||
      this.status === "idle" ||
      this.status === "loading"
    ) {
      return { ok: false, reason: "not-ready" };
    }

    if (this.identity.kind === "unknown") {
      return { ok: false, reason: "identity-unavailable" };
    }

    if (!this.initialized) {
      return { ok: false, reason: "not-ready" };
    }

    if (this.identity.kind !== "account") {
      return { ok: false, reason: "authentication-required" };
    }

    const account = { ...this.identity.account };

    try {
      const available = normalizeTrainingIds(
        this.readImportSource(source),
      );
      const accountProgress = this.store.getAccount(account);
      const completed = new Set(accountProgress.completed);

      const review: TrainingImportReview = {
        source,
        account,
        generation: this.identityGeneration,
        records: available.map((id) => ({
          id,
          alreadyCompleted: completed.has(id),
        })),
      };

      this.importReviews.set(review, structuredClone(review));

      return { ok: true, review };
    } catch {
      this.storageFailure();
      return { ok: false, reason: "storage-error" };
    }
  }

  /**
   * Import selected records only after explicit confirmation and a
   * fresh identity check. The original review is authoritative.
   * Source records remain intact; synchronization is separate.
   */
  async importVerifiedProgress(
    review: TrainingImportReview,
    selectedIds: readonly string[],
    confirmed: boolean,
  ): Promise<TrainingImportResult> {
    if (this.signal.aborted) {
      return { ok: false, reason: "aborted" };
    }
    if (this.importInProgress) {
      return { ok: false, reason: "busy" };
    }
    if (confirmed !== true) {
      return { ok: false, reason: "confirmation-required" };
    }
    const original = this.importReviews.get(review);
    if (!original) {
      return { ok: false, reason: "invalid-review" };
    }
    // Reject altered public metadata rather than silently accepting
    // an import whose displayed destination or records have changed.
    if (
      review.source !== original.source ||
      review.generation !== original.generation ||
      !review.account ||
      !sameTrainingAccount(review.account, original.account) ||
      !Array.isArray(review.records) ||
      review.records.length !== original.records.length ||
      !original.records.every((record, index) =>
        review.records[index]?.id === record.id &&
        review.records[index]?.alreadyCompleted === record.alreadyCompleted,
      )
    ) {
      return { ok: false, reason: "invalid-review" };
    }
    const { account, generation, source } = original;
    if (!this.isCurrentAccount(account, generation)) {
      return { ok: false, reason: "stale-review" };
    }
    if (
      !Array.isArray(selectedIds) ||
      selectedIds.length === 0 ||
      !selectedIds.every(isTrainingId)
    ) {
      return { ok: false, reason: "invalid-item" };
    }
    // Capture selection before awaiting network verification.
    const selected = normalizeTrainingIds(selectedIds);
    const reviewed = new Map(
      original.records.map((record) => [record.id, record]),
    );
    if (selected.some((id) => !reviewed.has(id))) {
      return { ok: false, reason: "not-reviewed" };
    }

    this.importInProgress = true;
    try {
      let verified: TrainingIdentityState;
      try {
        verified = await this.resolveIdentity(this.signal);
      } catch {
        verified = { kind: "unknown", reason: "network" };
      }
      return await this.withWrite<TrainingImportResult>(() => {
        if (this.signal.aborted) {
          return { ok: false, reason: "aborted" };
        }
        // An old response must never change a newer account's state.
        if (!this.isCurrentAccount(account, generation)) {
          return { ok: false, reason: "stale-review" };
        }
        if (verified.kind === "unknown") {
          this.identityGeneration++;
          this.identity = structuredClone(verified);
          this.progress = emptyProgress();
          this.initialized = false;
          this.failure = verified.reason === "network"
            ? "network" : "identity-unavailable";
          this.setStatus(verified.reason === "network"
            ? "offline" : "identity-unavailable");
          return { ok: false, reason: "identity-unavailable" };
        }
        if (
          verified.kind !== "account" ||
          !sameTrainingAccount(verified.account, account)
        ) {
          this.handleSyncFailure("account-changed");
          return { ok: false, reason: "account-changed" };
        }

        let imported: string[];
        let skipped: string[];
        try {
          const available = new Set(this.readImportSource(source));
          if (selected.some((id) => !available.has(id))) {
            return { ok: false, reason: "source-changed" };
          }
          const current = this.store.getAccount(account);
          const completed = new Set(current.completed);
          imported = selected.filter((id) =>
            !reviewed.get(id)?.alreadyCompleted && !completed.has(id),
          );
          skipped = selected.filter((id) => !imported.includes(id));
          // Eligibility and persistence share the same exclusive write lock.
          this.progress = imported.length > 0
            ? this.store.recordAccount(account, imported)
            : current;
        } catch {
          this.storageFailure();
          return { ok: false, reason: "storage-error" };
        }
        const result: TrainingImportResult = {
          ok: true,
          imported,
          skipped,
          pending: this.progress.pending.length > 0,
        };
        // Preserve an active sync's status. Do not claim server success.
        if (this.status === "ready" && result.pending) {
          this.setStatus("pending");
        } else {
          this.notify();
        }
        return result;
      });
    } catch {
      if (this.signal.aborted) return { ok: false, reason: "aborted" };
      if (!this.isCurrentAccount(account, generation)) return { ok: false, reason: "stale-review" };
      this.storageFailure();
      return { ok: false, reason: "storage-error" };
    } finally {
      this.importInProgress = false;
    }
  }

  /**
   * Return unresolved recovery journal records.
   *
   * These records must never be automatically
   * attributed or synchronized.
   */
  getRecoveryEntries(): TrainingJournalEntry[] {
    return this.journal.getEntries();
  }

  /**
   * Return journal entries that are not currently
   * being processed in this application runtime.
   */
  getRecoverableEntries(): TrainingJournalEntry[] {
    if (this.signal.aborted) {
      return [];
    }

    return this.journal
      .getEntries()
      .filter(
        (entry) =>
          !activeTrainingJournalEntries.has(
            entry.id,
          ),
      );
  }

  /**
   * Explicitly recover one journal entry into
   * unassigned storage.
   *
   * Recovery never assigns records directly
   * to a guest or authenticated account.
   */
  recoverCompletion(entryId: string): TrainingRecoveryResult {
    if (this.coordination) return { ok: false, reason: "storage-error" };
    return this.recoverCompletionUnlocked(entryId);
  }

  /** Recovery is exclusive against all active completion verification. */
  async recoverCompletionCoordinated(entryId: string): Promise<TrainingRecoveryResult> {
    if (this.signal.aborted) return { ok: false, reason: "aborted" };
    if (!this.coordination) return this.recoverCompletionUnlocked(entryId);
    const coordination = this.coordination;
    try {
      const result = await coordination.recovery(() =>
        coordination.write(() => this.recoverCompletionUnlocked(entryId)),
      );
      return result ?? { ok: false, reason: "busy" };
    } catch {
      this.storageFailure();
      return { ok: false, reason: "storage-error" };
    }
  }

  private recoverCompletionUnlocked(
    entryId: string,
  ): TrainingRecoveryResult {
    if (this.signal.aborted) {
      return {
        ok: false,
        reason: "aborted",
      };
    }

    if (
      activeTrainingJournalEntries.has(entryId)
    ) {
      return {
        ok: false,
        reason: "busy",
      };
    }

    let entry: TrainingJournalEntry | undefined;

    try {
      entry = this.journal
        .getEntries()
        .find(
          (existing) =>
            existing.id === entryId,
        );

    } catch {
      this.storageFailure();

      return {
        ok: false,
        reason: "storage-error",
      };
    }

    if (!entry) {
      return {
        ok: false,
        reason: "not-found",
      };
    }

    activeTrainingJournalEntries.add(
      entry.id,
    );

    try {
      // Preserve all completion identifiers
      // together without assigning ownership.
      try {
        const saved =
          this.store.recordUnassigned(
            entry.items,
          );

        this.unassignedCount =
          saved.completed.length;

      } catch {
        // Destination write failed.
        // Keep the original recovery journal.
        this.storageFailure();

        return {
          ok: false,
          reason: "storage-error",
        };
      }

      const result: TrainingRecoveryResult = {
        ok: true,
        destination: "unassigned",
        pending: false,
        recovered: [...entry.items],
      };

      try {
        // Only clear the journal after
        // successful destination persistence.
        this.journal.clear(entry.id);

      } catch {
        this.storageFailure();

        return {
          ...result,
          recoveryPending: true,
        };
      }

      this.notify();

      return result;

    } finally {
      activeTrainingJournalEntries.delete(
        entry.id,
      );
    }
  }

  /**
   * Persist a recovery entry before verifying
   * the completion's ownership.
   */
  async recordVerifiedCompletion(
    ids: readonly string[],
    attempt?: TrainingAttemptContext,
  ): Promise<VerifiedTrainingRecordResult> {
    if (this.signal.aborted) {
      return {
        ok: false,
        reason: "aborted",
      };
    }

    if (
      ids.length === 0 ||
      !ids.every(isTrainingId)
    ) {
      return {
        ok: false,
        reason: "invalid-item",
      };
    }

    // Capture before waiting on any lock. A later account or mutable caller
    // array must not change the original completed attempt.
    const items = normalizeTrainingIds(ids);
    const captured = attempt ?? (this.coordination ? this.beginAttempt() : undefined);
    try {
      return this.coordination
        ? await this.coordination.completion(() => this.recordStagedCompletion(items, captured))
        : await this.recordStagedCompletion(items, captured);
    } catch {
      this.storageFailure();
      return { ok: false, reason: "storage-error" };
    }
  }

  private async recordStagedCompletion(
    ids: readonly string[],
    attempt?: TrainingAttemptContext,
  ): Promise<VerifiedTrainingRecordResult> {
    let entry: TrainingJournalEntry;

    try {
      // Stage before network verification. Do not cancel a queued write on
      // route disposal: preserve the original completion for safe recovery.
      entry = this.coordination
        ? await this.coordination.write(() => this.journal.stage(ids))
        : this.journal.stage(ids);
    } catch {
      this.storageFailure();

      return {
        ok: false,
        reason: "storage-error",
      };
    }

    // Mark this journal entry as active.
    activeTrainingJournalEntries.add(
      entry.id,
    );

    try {
      const result =
        await this.recordVerifiedCompletionInternal(
          entry.items,
          attempt,
        );

      // Retain journal if destination write fails.
      if (!result.ok) {
        return result;
      }

      try {
        // Destination persistence succeeded; recovery remains gated until clear.
        if (this.coordination) await this.coordination.write(() => this.journal.clear(entry.id));
        else this.journal.clear(entry.id);

      } catch {
        this.storageFailure();

        return {
          ...result,
          recoveryPending: true,
        };
      }

      return result;

    } finally {
      // Always release the active entry marker,
      // including failed or cancelled operations.
      activeTrainingJournalEntries.delete(
        entry.id,
      );
    }
  }

  /**
   * Record a completed training activity only
   * under a freshly verified matching identity.
   *
   * If ownership cannot be verified, preserve
   * the completion in unassigned storage.
   */
  private async recordVerifiedCompletionInternal(
    ids: readonly string[],
    attempt?: TrainingAttemptContext,
  ): Promise<VerifiedTrainingRecordResult> {
    if (this.signal.aborted) {
      if (this.coordination) return this.withWrite(() => this.saveUnassignedCompletion(ids));
      return { ok: false, reason: "aborted" };
    }

    if (
      ids.length === 0 ||
      !ids.every(isTrainingId)
    ) {
      return {
        ok: false,
        reason: "invalid-item",
      };
    }

    const validIds = normalizeTrainingIds(ids);

    // Preserve the completion without attribution
    // if its original attempt identity is no
    // longer current.
    if (
      attempt !== undefined &&
      !this.isCurrentAttempt(attempt)
    ) {
      return this.withWrite(() => this.saveUnassignedCompletion(validIds));
    }

    // If the identity is not currently established,
    // preserve the activity without assigning ownership.
    if (
      !this.initialized ||
      this.identityRefresh ||
      this.identity.kind === "unknown"
    ) {
      return this.withWrite(() => this.saveUnassignedCompletion(validIds));
    }

    // Capture ownership before starting an
    // asynchronous identity check.
    const expectedIdentity =
      structuredClone(this.identity);

    const generation =
      this.identityGeneration;

    let verifiedIdentity: TrainingIdentityState;

    try {
      verifiedIdentity =
        await this.resolveIdentity(this.signal);
    } catch {
      verifiedIdentity = {
        kind: "unknown",
        reason: "network",
      };
    }

    return this.withWrite<VerifiedTrainingRecordResult>(() => {
      // An activity completed before navigation
      // should still be preserved if the view
      // was disposed during verification.
      if (this.signal.aborted) {
        return this.saveUnassignedCompletion(
          validIds,
        );
      }

      // Identity changed while verification was
      // in progress. Never assign the completion
      // to the newly selected account automatically.
      if (
        generation !== this.identityGeneration ||
        this.identityRefresh ||
        !this.sameConfirmedIdentity(
          expectedIdentity,
          this.identity,
        )
      ) {
        return this.saveUnassignedCompletion(
          validIds,
        );
      }

      // Fresh identity must match the identity
      // captured when the activity was completed.
      if (
        !this.sameConfirmedIdentity(
          expectedIdentity,
          verifiedIdentity,
        )
      ) {
        // Invalidate outstanding synchronization
        // operations using the previously known identity.
        this.identityGeneration++;

        this.identity = {
          kind: "unknown",
          reason:
            verifiedIdentity.kind === "unknown"
              ? verifiedIdentity.reason
              : "invalid",
        };

        this.progress = emptyProgress();

        if (verifiedIdentity.kind === "unknown") {
          this.failure =
            verifiedIdentity.reason === "network"
              ? "network"
              : "identity-unavailable";

          this.setStatus(
            verifiedIdentity.reason === "network"
              ? "offline"
              : "identity-unavailable",
          );
        } else {
          this.failure = "account-changed";

          this.setStatus("account-changed");
        }

        return this.saveUnassignedCompletion(
          validIds,
        );
      }

      // Both identity and generation are still valid.
      // Perform the synchronous local storage operation.
      const destination =
        expectedIdentity.kind === "account"
          ? "account"
          : "guest";

      const result = this.recordCompletionUnlocked(
        validIds,
      );

      if (!result.ok) {
        if (result.reason === "storage-error") {
          return {
            ok: false,
            reason: "storage-error",
          };
        }

        if (result.reason === "invalid-item") {
          return {
            ok: false,
            reason: "invalid-item",
          };
        }

        return this.saveUnassignedCompletion(
          validIds,
        );
      }

      return {
        ok: true,
        destination,
        pending: result.pending,
      };
    });
  }

  // ==========================================================
  // Synchronization failure handling
  // ==========================================================

  private handleSyncFailure(
    reason: TrainingApiFailureReason,
  ): void {
    if (this.signal.aborted) return;

    this.failure = reason;

    switch (reason) {
      case "aborted":
        this.setStatus("sync-error");
        return;

      case "network":
        this.setStatus("offline");
        return;

      case "identity-unavailable":
        this.identityGeneration++;

        this.identity = {
          kind: "unknown",
          reason: "invalid",
        };

        this.progress = emptyProgress();

        this.initialized = false;

        this.setStatus("identity-unavailable");

        return;

      case "account-changed":
      case "unauthenticated":
        this.identityGeneration++;

        this.initialized = false;

        this.identity = {
          kind: "unknown",
          reason: "invalid",
        };

        // Hide stale account progress from this view.
        // The original stored progress remains intact.
        this.progress = emptyProgress();

        this.setStatus("account-changed");

        return;

      default:
        this.setStatus("sync-error");

        return;
    }
  }

  // ==========================================================
  // Account progress reconciliation
  // ==========================================================

  private reconcile(
    account: TrainingAccount,
    completed: readonly string[],
    generation: number,
  ): boolean {
    if (
      !this.isCurrentAccount(account, generation)
    ) {
      return false;
    }

    try {
      this.progress =
        this.store.reconcileAccount(
          account,
          completed,
        );

      this.notify();

      return this.isCurrentAccount(
        account,
        generation,
      );

    } catch {
      this.storageFailure();

      return false;
    }
  }

  // ==========================================================
  // Account synchronization
  // ==========================================================

  synchronize(): Promise<void> {
    if (
      this.signal.aborted ||
      !this.initialized ||
      this.identityRefresh ||
      this.identity.kind !== "account"
    ) {
      return Promise.resolve();
    }

    const account = {
      ...this.identity.account,
    };

    const generation = this.identityGeneration;

    // Requests for the same identity generation
    // share the existing synchronization operation.
    if (
      this.synchronization &&
      this.synchronizationGeneration === generation
    ) {
      return this.synchronization;
    }

    // A previous identity may still have an
    // outstanding synchronization operation.
    const previous = this.synchronization;

    const task: Promise<void> = Promise.resolve()
      .then(async () => {
        // Avoid overlapping network synchronization
        // operations belonging to different accounts.
        if (previous) {
          try {
            await previous;
          } catch {
            // A failed previous operation must not
            // prevent a new valid account from syncing.
          }
        }

        await this.synchronizeInternal(
          account,
          generation,
          release,
        );
      })
      .finally(() => {
        release();
      });

    const release = (): void => {
      // An older operation must never clear
      // the reference to a newer operation.
      if (this.synchronization === task) {
        this.synchronization = null;
        this.synchronizationGeneration = null;
      }
    };

    this.synchronization = task;
    this.synchronizationGeneration = generation;

    return task;
  }

  private async synchronizeInternal(
    account: TrainingAccount,
    generation: number,
    release: () => void,
  ): Promise<void> {
    if (
      !this.isCurrentAccount(
        account,
        generation,
      )
    ) {
      return;
    }

    this.failure = null;

    this.setStatus("syncing");

    try {
      if (
        !this.isCurrentAccount(
          account,
          generation,
        )
      ) {
        return;
      }

      // ======================================================
      // Step 1: Retrieve authoritative server progress.
      // ======================================================

      const remote = await this.api.loadCompleted(
        account,
      );

      if (
        !this.isCurrentAccount(
          account,
          generation,
        )
      ) {
        return;
      }

      if (!remote.ok) {
        this.handleSyncFailure(remote.reason);

        return;
      }

      // ======================================================
      // Step 2: Merge server-confirmed progress.
      // ======================================================

      if (
        !(this.coordination
          ? await this.coordination.write(() => this.reconcile(account, remote.completed, generation))
          : this.reconcile(account, remote.completed, generation))
      ) {
        return;
      }

      // ======================================================
      // Step 3: Process the latest pending queue.
      // ======================================================

      let submitted = 0;

      while (
        submitted < MAX_TRAINING_SYNC_SUBMISSIONS
      ) {
        if (
          !this.isCurrentAccount(
            account,
            generation,
          )
        ) {
          return;
        }

        // Read current storage instead of using
        // a fixed snapshot captured earlier.
        const current = this.store.getAccount(
          account,
        );

        const id = current.pending[0];

        if (id === undefined) {
          break;
        }

        submitted++;

        // ====================================================
        // Step 4: Submit one pending completion.
        // ====================================================

        const result =
          await this.api.recordCompleted(
            account,
            id,
          );

        if (
          !this.isCurrentAccount(
            account,
            generation,
          )
        ) {
          return;
        }

        if (!result.ok) {
          this.handleSyncFailure(
            result.reason,
          );

          return;
        }

        // Defensive acknowledgment validation.
        // Do not remove a pending item unless
        // the server confirms that specific item.
        if (!result.completed.includes(id)) {
          this.handleSyncFailure(
            "not-acknowledged",
          );

          return;
        }

        // ====================================================
        // Step 5: Reconcile confirmed records.
        // ====================================================

        if (
          !(this.coordination
          ? await this.coordination.write(() => this.reconcile(account, result.completed, generation))
          : this.reconcile(account, result.completed, generation))
        ) {
          return;
        }

        // The next iteration reads storage again.
        // Newly recorded completions can therefore
        // be processed during the same pass.
      }

      // ======================================================
      // Step 6: Publish the latest synchronization result.
      // ======================================================

      if (
        !this.isCurrentAccount(
          account,
          generation,
        )
      ) {
        return;
      }

      this.progress = this.store.getAccount(
        account,
      );

      this.failure = null;

      const finalStatus: TrainingControllerStatus =
        this.progress.pending.length > 0
          ? "pending"
          : "ready";

      // Release the completed operation before
      // publishing its final status.
      //
      // A new synchronization request triggered
      // by this notification can start a new pass.
      release();

      this.setStatus(finalStatus);

    } catch {
      if (
        !this.isCurrentAccount(
          account,
          generation,
        )
      ) {
        return;
      }

      this.storageFailure();
    }
  }
}
