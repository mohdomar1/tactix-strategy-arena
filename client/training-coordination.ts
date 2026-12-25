/**
 * Cooperative, origin-scoped coordination of training mutations. All short
 * localStorage read/modify/write sections use one exclusive lock; independent
 * completions can verify their identities concurrently. Recovery takes the
 * exclusive side of the completion gate, without waiting for network work.
 *
 * Keep the lock names stable across application releases. This coordinates
 * upgraded tabs only, so close/reload old tabs when upgrading.
 */
export interface TrainingCoordination {
  write<T>(operation: () => T): Promise<T>;
  completion<T>(operation: () => Promise<T>): Promise<T>;
  recovery<T>(operation: () => Promise<T>): Promise<T | null>;
}

export const TRAINING_WRITE_LOCK = "tactix.training.write";
export const TRAINING_COMPLETION_GATE = "tactix.training.completion";

export function createBrowserTrainingCoordination(): TrainingCoordination {
  // An insecure context or restricted browser may not expose Web Locks.
  // Fail closed rather than silently reverting to racy storage mutations.
  const locks = () => {
    if (typeof navigator === "undefined" || !navigator.locks)
      throw new Error("Training storage requires browser Web Locks (HTTPS or localhost).");
    return navigator.locks;
  };
  return {
    async write(operation) {
      return locks().request(TRAINING_WRITE_LOCK, { mode: "exclusive" }, () => operation());
    },
    async completion(operation) {
      return locks().request(TRAINING_COMPLETION_GATE, { mode: "shared" }, () => operation());
    },
    async recovery(operation) {
      return locks().request(TRAINING_COMPLETION_GATE, { mode: "exclusive", ifAvailable: true },
        (lock) => lock ? operation() : null);
    },
  };
}
