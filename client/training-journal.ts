
import {
  isTrainingId,
  normalizeTrainingIds,
  type TrainingStorage,
} from "./training-progress.js";

// ============================================================
// Recovery journal types and storage key
// ============================================================

export const TRAINING_JOURNAL_KEY =
  "tactix.training.journal.v1";

export interface TrainingJournalEntry {
  id: string;
  items: string[];
}

interface TrainingJournalDocument {
  version: 1;
  entries: TrainingJournalEntry[];
}

// ============================================================
// Completion recovery journal
// ============================================================

export class TrainingCompletionJournal {
  constructor(
    private readonly storage: TrainingStorage,
  ) {}

  /**
   * Read and validate existing journal records.
   * Malformed data must not be silently overwritten.
   */
  private read(): TrainingJournalDocument {
    const raw = this.storage.getItem(
      TRAINING_JOURNAL_KEY,
    );

    if (raw === null) {
      return {
        version: 1,
        entries: [],
      };
    }

    const value: unknown = JSON.parse(raw);

    if (
      !value ||
      typeof value !== "object" ||
      !("version" in value) ||
      value.version !== 1 ||
      !("entries" in value) ||
      !Array.isArray(value.entries)
    ) {
      throw new Error(
        "Invalid training recovery journal",
      );
    }

    const entries: TrainingJournalEntry[] = [];
    const seen = new Set<string>();

    for (const entry of value.entries) {
      if (
        !entry ||
        typeof entry !== "object" ||
        typeof entry.id !== "string" ||
        entry.id.length === 0 ||
        seen.has(entry.id) ||
        !Array.isArray(entry.items) ||
        entry.items.length === 0 ||
        !entry.items.every(isTrainingId)
      ) {
        throw new Error(
          "Invalid training recovery entry",
        );
      }

      seen.add(entry.id);

      entries.push({
        id: entry.id,
        items: normalizeTrainingIds(
          entry.items,
        ),
      });
    }

    return {
      version: 1,
      entries,
    };
  }

  /**
   * Persist the complete journal document.
   */
  private write(
    document: TrainingJournalDocument,
  ): void {
    this.storage.setItem(
      TRAINING_JOURNAL_KEY,
      JSON.stringify(document),
    );
  }

  /**
   * Return independent copies of unresolved entries.
   */
  getEntries(): TrainingJournalEntry[] {
    return this.read().entries;
  }

  /**
   * Save a completion before starting any
   * asynchronous verification.
   */
  stage(
    ids: readonly string[],
  ): TrainingJournalEntry {
    if (
      ids.length === 0 ||
      !ids.every(isTrainingId)
    ) {
      throw new Error(
        "Invalid training completion identifiers",
      );
    }

    const document = this.read();

    const entry: TrainingJournalEntry = {
      id: crypto.randomUUID(),
      items: normalizeTrainingIds(ids),
    };

    if (
      document.entries.some(
        (existing) => existing.id === entry.id,
      )
    ) {
      throw new Error(
        "Duplicate training journal identifier",
      );
    }

    document.entries.push(entry);

    this.write(document);

    return {
      id: entry.id,
      items: [...entry.items],
    };
  }

  /**
   * Remove only the specified entry after
   * successful completion persistence.
   */
  clear(entryId: string): void {
    const document = this.read();

    const remaining = document.entries.filter(
      (entry) => entry.id !== entryId,
    );

    if (
      remaining.length ===
      document.entries.length
    ) {
      return;
    }

    this.write({
      version: 1,
      entries: remaining,
    });
  }
}
