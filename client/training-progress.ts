
export type TrainingIdentity = {
  provider: "local" | "sites";
  userId: string | null;
};

export type TrainingAccount = {
  provider: "local" | "sites";
  userId: string;
};

export type TrainingProgress = {
  version: 2;
  completed: string[];
  pending: string[];
};

export type TrainingStorage = Pick<
  Storage,
  "getItem" | "setItem"
>;

export const TRAINING_STORAGE_KEYS = {
  v1: "tactix.training.completed.v1",
  legacy: "tactix.training.legacy.v2",
  guest: "tactix.training.guest.v2",
  unassigned: "tactix.training.unassigned.v2",
  accountPrefix: "tactix.training.account.v2:",
} as const;

/**
 * Validate the identifier format used by the existing
 * training API.
 */
export function isTrainingId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[a-z0-9][a-z0-9:_.-]{0,79}$/i.test(value)
  );
}

/**
 * Validate, deduplicate and sort completion identifiers.
 */
export function normalizeTrainingIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return [...new Set(value.filter(isTrainingId))].sort();
}

/**
 * Generate an account-specific storage key.
 */
export function accountStorageKey(
  account: TrainingAccount,
): string {
  if (
    !["local", "sites"].includes(account.provider) ||
    typeof account.userId !== "string" ||
    !account.userId.trim()
  ) {
    throw new Error("Invalid training account.");
  }

  return (
    TRAINING_STORAGE_KEYS.accountPrefix +
    account.provider +
    ":" +
    encodeURIComponent(account.userId)
  );
}

function emptyProgress(): TrainingProgress {
  return {
    version: 2,
    completed: [],
    pending: [],
  };
}

function decodeProgress(raw: string): TrainingProgress {
  const value: unknown = JSON.parse(raw);

  if (
    !value ||
    typeof value !== "object" ||
    !("version" in value) ||
    value.version !== 2 ||
    !("completed" in value) ||
    !Array.isArray(value.completed) ||
    !("pending" in value) ||
    !Array.isArray(value.pending)
  ) {
    throw new Error("Invalid training progress document.");
  }

  const completed = normalizeTrainingIds(value.completed);
  const pending = normalizeTrainingIds(value.pending).filter(
    (id) => completed.includes(id),
  );

  return {
    version: 2,
    completed,
    pending,
  };
}

/**
 * Account-aware local training progress storage.
 *
 * This class does not authenticate users or perform
 * network requests. Its caller must provide a verified
 * account identity.
 */
export class TrainingProgressStore {
  constructor(
    private readonly storage: TrainingStorage,
  ) {}

  private read(key: string): TrainingProgress {
    const raw = this.storage.getItem(key);

    return raw === null
      ? emptyProgress()
      : decodeProgress(raw);
  }

  private write(
    key: string,
    progress: TrainingProgress,
  ): TrainingProgress {
    const completed = normalizeTrainingIds(
      progress.completed,
    );

    const pending = normalizeTrainingIds(
      progress.pending,
    ).filter((id) => completed.includes(id));

    const result: TrainingProgress = {
      version: 2,
      completed,
      pending,
    };

    this.storage.setItem(key, JSON.stringify(result));

    return result;
  }

  /**
   * Preserve historical device-wide progress without
   * assigning it to any authenticated account.
   *
   * Keep the original v1 records intact.
   */
  migrateLegacy(): TrainingProgress {
    const existing = this.storage.getItem(
      TRAINING_STORAGE_KEYS.legacy,
    );

    if (existing !== null) {
      return decodeProgress(existing);
    }

    const raw = this.storage.getItem(
      TRAINING_STORAGE_KEYS.v1,
    );

    if (raw === null) {
      return emptyProgress();
    }

    const value: unknown = JSON.parse(raw);

    if (!Array.isArray(value)) {
      throw new Error("Invalid legacy training progress.");
    }

    return this.write(
      TRAINING_STORAGE_KEYS.legacy,
      {
        version: 2,
        completed: normalizeTrainingIds(value),
        pending: [],
      },
    );
  }

  getLegacy(): TrainingProgress {
    return this.read(TRAINING_STORAGE_KEYS.legacy);
  }

  getGuest(): TrainingProgress {
    return this.read(TRAINING_STORAGE_KEYS.guest);
  }
  /**
 * Retrieve progress whose ownership could not
 * be verified when the activity was completed.
 */
getUnassigned(): TrainingProgress {
  return this.read(
    TRAINING_STORAGE_KEYS.unassigned,
  );
}

  getAccount(
    account: TrainingAccount,
  ): TrainingProgress {
    return this.read(accountStorageKey(account));
  }

  /**
   * Record guest progress without creating
   * authenticated synchronization requests.
   */
  recordGuest(
    ids: readonly string[],
  ): TrainingProgress {
    const progress = this.getGuest();

    return this.write(
      TRAINING_STORAGE_KEYS.guest,
      {
        version: 2,
        completed: [
          ...progress.completed,
          ...normalizeTrainingIds(ids),
        ],
        pending: [],
      },
    );
  }
/**
 * Preserve completions without assigning them
 * to a guest or authenticated account.
 *
 * Unassigned progress must never create
 * pending server uploads automatically.
 */
recordUnassigned(
  ids: readonly string[],
): TrainingProgress {
  const progress = this.getUnassigned();

  return this.write(
    TRAINING_STORAGE_KEYS.unassigned,
    {
      version: 2,
      completed: [
        ...progress.completed,
        ...normalizeTrainingIds(ids),
      ],
      pending: [],
    },
  );
}
  /**
   * Save account completions and pending uploads
   * together in a single storage document.
   */
  recordAccount(
    account: TrainingAccount,
    ids: readonly string[],
  ): TrainingProgress {
    const progress = this.getAccount(account);
    const validIds = normalizeTrainingIds(ids);

    return this.write(
      accountStorageKey(account),
      {
        version: 2,
        completed: [
          ...progress.completed,
          ...validIds,
        ],
        pending: [
          ...progress.pending,
          ...validIds,
        ],
      },
    );
  }

  /**
   * Merge confirmed server records.
   *
   * Remove pending identifiers only when the server
   * confirms that those identifiers are stored.
   */
  reconcileAccount(
    account: TrainingAccount,
    serverIds: readonly string[],
  ): TrainingProgress {
    const progress = this.getAccount(account);

    const confirmed = new Set(
      normalizeTrainingIds(serverIds),
    );

    return this.write(
      accountStorageKey(account),
      {
        version: 2,
        completed: [
          ...progress.completed,
          ...confirmed,
        ],
        pending: progress.pending.filter(
          (id) => !confirmed.has(id),
        ),
      },
    );
  }

  /**
   * Import selected guest or historical records.
   *
   * The caller must obtain explicit user consent
   * before invoking this method.
   */
  /**
 * Import selected guest, historical or
 * unassigned progress records.
 *
 * The caller must obtain explicit user consent
 * before invoking this method.
 */
importProgress(
  account: TrainingAccount,
  source: "guest" | "legacy" | "unassigned",
  selectedIds: readonly string[],
): TrainingProgress {
  const available =
    source === "guest"
      ? this.getGuest().completed
      : source === "legacy"
        ? this.getLegacy().completed
        : this.getUnassigned().completed;

  const selected = normalizeTrainingIds(
    selectedIds,
  ).filter((id) => available.includes(id));

  if (selected.length === 0) {
    return this.getAccount(account);
  }

  return this.recordAccount(account, selected);
}
}
