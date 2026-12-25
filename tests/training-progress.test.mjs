
import test from "node:test";
import assert from "node:assert/strict";

import {
  TrainingProgressStore,
  TRAINING_STORAGE_KEYS,
  isTrainingId,
  normalizeTrainingIds,
  accountStorageKey,
} from "../dist-lib/client/training-progress.js";

// ============================================================
// Test fixtures
// ============================================================

const accountA = {
  provider: "local",
  userId: "account-a",
};

const accountB = {
  provider: "local",
  userId: "account-b",
};

const hostedAccountA = {
  provider: "sites",
  userId: "account-a",
};

const opening = "lesson:opening";
const redirect = "lesson:redirect";
const claim = "lesson:claim";
const puzzle = "puzzle:safe-destination";
const daily = "daily:2026-11-30";

function createStorage(initial = {}) {
  const entries = new Map(Object.entries(initial));

  return {
    getItem(key) {
      return entries.get(key) ?? null;
    },

    setItem(key, value) {
      entries.set(key, String(value));
    },

    entries,
  };
}

function fixture(initial = {}) {
  const storage = createStorage(initial);

  return {
    storage,
    store: new TrainingProgressStore(storage),
  };
}

const empty = {
  version: 2,
  completed: [],
  pending: [],
};

// ============================================================
// Identifier validation — TP-001 to TP-004
// ============================================================

test("TP-001 accepts valid training identifiers", () => {
  for (const id of [
    opening,
    puzzle,
    daily,
    "lesson:test_item",
    "lesson:test.item",
    "Lesson:Opening",
  ]) {
    assert.equal(isTrainingId(id), true);
  }
});

test("TP-002 rejects invalid training identifiers", () => {
  for (const id of [
    "",
    " ",
    "invalid item",
    "../invalid",
    ":invalid",
    "lesson/<invalid>",
    null,
    undefined,
    123,
    {},
    [],
  ]) {
    assert.equal(isTrainingId(id), false);
  }
});

test("TP-003 enforces identifier length boundaries", () => {
  assert.equal(isTrainingId("a"), true);
  assert.equal(isTrainingId("a".repeat(80)), true);
  assert.equal(isTrainingId("a".repeat(81)), false);
});

test("TP-004 normalizes, deduplicates and sorts IDs", () => {
  assert.deepEqual(
    normalizeTrainingIds([
      redirect,
      opening,
      redirect,
      null,
      "invalid item",
    ]),
    [opening, redirect].sort(),
  );

  assert.deepEqual(normalizeTrainingIds(null), []);
  assert.deepEqual(normalizeTrainingIds({}), []);
});

// ============================================================
// Account storage keys — TP-005 to TP-008
// ============================================================

test("TP-005 creates an account-specific storage key", () => {
  assert.equal(
    accountStorageKey(accountA),
    "tactix.training.account.v2:local:account-a",
  );
});

test("TP-006 separates different account identifiers", () => {
  assert.notEqual(
    accountStorageKey(accountA),
    accountStorageKey(accountB),
  );
});

test("TP-007 separates authentication providers", () => {
  assert.notEqual(
    accountStorageKey(accountA),
    accountStorageKey(hostedAccountA),
  );
});

test("TP-008 rejects invalid account identities", () => {
  for (const identity of [
    { provider: "local", userId: "" },
    { provider: "local", userId: "   " },
    { provider: "local", userId: null },
    { provider: "unknown", userId: "account-a" },
  ]) {
    assert.throws(
      () => accountStorageKey(identity),
      /Invalid training account/,
    );
  }
});

// ============================================================
// Guest progress — TP-009 to TP-012
// ============================================================

test("TP-009 starts with empty guest progress", () => {
  const { store } = fixture();

  assert.deepEqual(store.getGuest(), empty);
});

test("TP-010 records guest progress without pending uploads", () => {
  const { store } = fixture();

  assert.deepEqual(store.recordGuest([opening]), {
    version: 2,
    completed: [opening],
    pending: [],
  });
});

test("TP-011 prevents duplicate guest completions", () => {
  const { store } = fixture();

  store.recordGuest([opening, opening]);
  store.recordGuest([opening, redirect]);

  assert.deepEqual(store.getGuest(), {
    version: 2,
    completed: [opening, redirect].sort(),
    pending: [],
  });
});

test("TP-012 persists guest progress across store instances", () => {
  const { store, storage } = fixture();

  store.recordGuest([opening]);

  const restored = new TrainingProgressStore(storage);

  assert.deepEqual(restored.getGuest().completed, [
    opening,
  ]);
});

// ============================================================
// Account progress — TP-013 to TP-017
// ============================================================

test("TP-013 starts with empty account progress", () => {
  const { store } = fixture();

  assert.deepEqual(store.getAccount(accountA), empty);
});

test("TP-014 records completion and pending upload together", () => {
  const { store } = fixture();

  assert.deepEqual(
    store.recordAccount(accountA, [opening]),
    {
      version: 2,
      completed: [opening],
      pending: [opening],
    },
  );
});

test("TP-015 isolates Account A from Account B", () => {
  const { store } = fixture();

  store.recordAccount(accountA, [opening]);

  assert.deepEqual(store.getAccount(accountB), empty);
});

test("TP-016 isolates guest and account progress", () => {
  const { store } = fixture();

  store.recordGuest([opening]);
  store.recordAccount(accountA, [redirect]);

  assert.deepEqual(store.getGuest().completed, [
    opening,
  ]);

  assert.deepEqual(
    store.getAccount(accountA).completed,
    [redirect],
  );

  assert.deepEqual(store.getAccount(accountB), empty);
});

test("TP-017 persists deduplicated account pending records", () => {
  const { store, storage } = fixture();

  store.recordAccount(accountA, [opening, opening]);
  store.recordAccount(accountA, [opening, redirect]);

  const restored = new TrainingProgressStore(storage);

  assert.deepEqual(restored.getAccount(accountA), {
    version: 2,
    completed: [opening, redirect].sort(),
    pending: [opening, redirect].sort(),
  });
});

// ============================================================
// Legacy migration — TP-018 to TP-022
// ============================================================

test("TP-018 handles missing legacy progress", () => {
  const { store } = fixture();

  assert.deepEqual(store.migrateLegacy(), empty);
});

test("TP-019 migrates and normalizes version 1 progress", () => {
  const { store } = fixture({
    [TRAINING_STORAGE_KEYS.v1]: JSON.stringify([
      opening,
      redirect,
      opening,
      "invalid item",
    ]),
  });

  assert.deepEqual(store.migrateLegacy(), {
    version: 2,
    completed: [opening, redirect].sort(),
    pending: [],
  });
});

test("TP-020 preserves the original version 1 records", () => {
  const original = JSON.stringify([opening, redirect]);

  const { store, storage } = fixture({
    [TRAINING_STORAGE_KEYS.v1]: original,
  });

  store.migrateLegacy();

  assert.equal(
    storage.getItem(TRAINING_STORAGE_KEYS.v1),
    original,
  );
});

test("TP-021 makes legacy migration idempotent", () => {
  const { store } = fixture({
    [TRAINING_STORAGE_KEYS.v1]: JSON.stringify([
      opening,
    ]),
  });

  const first = store.migrateLegacy();
  const second = store.migrateLegacy();

  assert.deepEqual(first, second);
});

test("TP-022 does not assign legacy progress to any account", () => {
  const { store } = fixture({
    [TRAINING_STORAGE_KEYS.v1]: JSON.stringify([
      opening,
    ]),
  });

  store.migrateLegacy();

  assert.deepEqual(store.getAccount(accountA), empty);
  assert.deepEqual(store.getAccount(accountB), empty);
  assert.deepEqual(store.getGuest(), empty);
});

// ============================================================
// Server reconciliation — TP-023 to TP-027
// ============================================================

test("TP-023 merges server completions into account progress", () => {
  const { store } = fixture();

  store.recordAccount(accountA, [opening]);
  store.reconcileAccount(accountA, [redirect]);

  assert.deepEqual(store.getAccount(accountA), {
    version: 2,
    completed: [opening, redirect].sort(),
    pending: [opening],
  });
});

test("TP-024 removes acknowledged pending records", () => {
  const { store } = fixture();

  store.recordAccount(accountA, [opening]);
  store.reconcileAccount(accountA, [opening]);

  assert.deepEqual(store.getAccount(accountA), {
    version: 2,
    completed: [opening],
    pending: [],
  });
});

test("TP-025 retains records not acknowledged by the server", () => {
  const { store } = fixture();

  store.recordAccount(accountA, [opening, redirect]);
  store.reconcileAccount(accountA, [opening]);

  assert.deepEqual(store.getAccount(accountA), {
    version: 2,
    completed: [opening, redirect].sort(),
    pending: [redirect],
  });
});

test("TP-026 empty server results do not erase local progress", () => {
  const { store } = fixture();

  store.recordAccount(accountA, [opening]);
  store.reconcileAccount(accountA, []);

  assert.deepEqual(store.getAccount(accountA), {
    version: 2,
    completed: [opening],
    pending: [opening],
  });
});

test("TP-027 reconciliation does not affect another account", () => {
  const { store } = fixture();

  store.recordAccount(accountB, [claim]);
  store.reconcileAccount(accountA, [opening]);

  assert.deepEqual(store.getAccount(accountB), {
    version: 2,
    completed: [claim],
    pending: [claim],
  });
});

// ============================================================
// Selective progress import — TP-028 to TP-031
// ============================================================

test("TP-028 imports selected guest completions", () => {
  const { store } = fixture();

  store.recordGuest([opening, redirect]);

  assert.deepEqual(
    store.importProgress(accountA, "guest", [opening]),
    {
      version: 2,
      completed: [opening],
      pending: [opening],
    },
  );
});

test("TP-029 imports selected legacy completions", () => {
  const { store } = fixture({
    [TRAINING_STORAGE_KEYS.v1]: JSON.stringify([
      opening,
      redirect,
    ]),
  });

  store.migrateLegacy();

  assert.deepEqual(
    store.importProgress(accountA, "legacy", [
      redirect,
    ]),
    {
      version: 2,
      completed: [redirect],
      pending: [redirect],
    },
  );
});

test("TP-030 rejects unavailable imported identifiers", () => {
  const { store } = fixture();

  store.recordGuest([opening]);

  assert.deepEqual(
    store.importProgress(accountA, "guest", [
      redirect,
    ]),
    empty,
  );
});

test("TP-031 preserves import source and other accounts", () => {
  const { store } = fixture();

  store.recordGuest([opening]);

  store.importProgress(accountA, "guest", [
    opening,
    opening,
  ]);

  assert.deepEqual(store.getGuest().completed, [
    opening,
  ]);

  assert.deepEqual(
    store.getAccount(accountA).pending,
    [opening],
  );

  assert.deepEqual(store.getAccount(accountB), empty);
});

// ============================================================
// Storage failure handling — TP-032 to TP-036
// ============================================================

test("TP-032 rejects malformed legacy JSON without overwriting", () => {
  const { store, storage } = fixture({
    [TRAINING_STORAGE_KEYS.v1]: "{invalid-json",
  });

  assert.throws(() => store.migrateLegacy());

  assert.equal(
    storage.getItem(TRAINING_STORAGE_KEYS.v1),
    "{invalid-json",
  );

  assert.equal(
    storage.getItem(TRAINING_STORAGE_KEYS.legacy),
    null,
  );
});

test("TP-033 rejects malformed version 2 documents", () => {
  const { store } = fixture({
    [TRAINING_STORAGE_KEYS.guest]: JSON.stringify({
      version: 1,
      completed: [],
      pending: [],
    }),
  });

  assert.throws(
    () => store.getGuest(),
    /Invalid training progress document/,
  );
});

test("TP-034 propagates storage read failures", () => {
  const store = new TrainingProgressStore({
    getItem() {
      throw new Error("Storage unavailable");
    },
    setItem() {},
  });

  assert.throws(
    () => store.getGuest(),
    /Storage unavailable/,
  );
});

test("TP-035 propagates storage write failures", () => {
  const store = new TrainingProgressStore({
    getItem() {
      return null;
    },
    setItem() {
      throw new Error("Storage quota exceeded");
    },
  });

  assert.throws(
    () => store.recordAccount(accountA, [opening]),
    /Storage quota exceeded/,
  );
});

test("TP-036 removes invalid and orphaned pending IDs", () => {
  const { store } = fixture({
    [accountStorageKey(accountA)]: JSON.stringify({
      version: 2,
      completed: [opening, opening],
      pending: [
        opening,
        redirect,
        null,
        "invalid item",
      ],
    }),
  });

  assert.deepEqual(store.getAccount(accountA), {
    version: 2,
    completed: [opening],
    pending: [opening],
  });
});

// ============================================================
// Daily completion persistence — TP-037 to TP-038
// ============================================================

test("TP-037 stores daily and puzzle records together", () => {
  const { store, storage } = fixture();

  store.recordAccount(accountA, [puzzle, daily]);

  const restored = new TrainingProgressStore(storage);

  assert.deepEqual(restored.getAccount(accountA), {
    version: 2,
    completed: [puzzle, daily].sort(),
    pending: [puzzle, daily].sort(),
  });
});

test("TP-038 retains daily pending record after partial acknowledgment", () => {
  const { store } = fixture();

  store.recordAccount(accountA, [puzzle, daily]);

  store.reconcileAccount(accountA, [puzzle]);

  assert.deepEqual(store.getAccount(accountA), {
    version: 2,
    completed: [puzzle, daily].sort(),
    pending: [daily],
  });

  store.reconcileAccount(accountA, [puzzle, daily]);

  assert.deepEqual(store.getAccount(accountA), {
    version: 2,
    completed: [puzzle, daily].sort(),
    pending: [],
  });
});


// ============================================================
// Unassigned training progress — TP-039 to TP-054
// ============================================================

const unassignedAccountA = {
  provider: "local",
  userId: "unassigned-test-a",
};

const unassignedAccountB = {
  provider: "local",
  userId: "unassigned-test-b",
};

const unassignedOpening = "lesson:opening";
const unassignedRedirect = "lesson:redirect";
const unassignedClaim = "lesson:claim";

function unassignedFixture() {
  const map = new Map();
  const writes = [];

  const storage = {
    getItem(key) {
      return map.get(key) ?? null;
    },

    setItem(key, value) {
      writes.push({ key, value });
      map.set(key, value);
    },
  };

  const store = new TrainingProgressStore(storage);

  return {
    map,
    writes,
    storage,
    store,
  };
}

test("TP-039 uses an independent unassigned storage key", () => {
  assert.equal(
    TRAINING_STORAGE_KEYS.unassigned,
    "tactix.training.unassigned.v2",
  );

  assert.notEqual(
    TRAINING_STORAGE_KEYS.unassigned,
    TRAINING_STORAGE_KEYS.guest,
  );

  assert.notEqual(
    TRAINING_STORAGE_KEYS.unassigned,
    TRAINING_STORAGE_KEYS.legacy,
  );

  assert.notEqual(
    TRAINING_STORAGE_KEYS.unassigned,
    accountStorageKey(unassignedAccountA),
  );
});

test("TP-040 starts with empty unassigned progress", () => {
  const f = unassignedFixture();

  assert.deepEqual(
    f.store.getUnassigned(),
    {
      version: 2,
      completed: [],
      pending: [],
    },
  );

  assert.equal(f.writes.length, 0);
});

test("TP-041 records unassigned completion locally", () => {
  const f = unassignedFixture();

  const progress = f.store.recordUnassigned([
    unassignedOpening,
  ]);

  assert.deepEqual(progress, {
    version: 2,
    completed: [unassignedOpening],
    pending: [],
  });

  assert.deepEqual(
    f.store.getUnassigned(),
    progress,
  );

  assert.equal(
    f.writes[0].key,
    TRAINING_STORAGE_KEYS.unassigned,
  );
});

test("TP-042 unassigned completions never create pending uploads", () => {
  const f = unassignedFixture();

  f.store.recordUnassigned([
    unassignedOpening,
    unassignedRedirect,
  ]);

  assert.deepEqual(
    f.store.getUnassigned().pending,
    [],
  );

  assert.deepEqual(
    f.store.getAccount(unassignedAccountA).pending,
    [],
  );

  assert.deepEqual(
    f.store.getAccount(unassignedAccountB).pending,
    [],
  );
});

test("TP-043 normalizes and deduplicates unassigned identifiers", () => {
  const f = unassignedFixture();

  f.store.recordUnassigned([
    unassignedRedirect,
    unassignedOpening,
    unassignedOpening,
    "",
    null,
    123,
    "../invalid",
  ]);

  f.store.recordUnassigned([
    unassignedRedirect,
  ]);

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [
      unassignedOpening,
      unassignedRedirect,
    ],
  );
});

test("TP-044 restores unassigned progress across store instances", () => {
  const f = unassignedFixture();

  f.store.recordUnassigned([
    unassignedOpening,
  ]);

  const restored = new TrainingProgressStore(
    f.storage,
  );

  assert.deepEqual(
    restored.getUnassigned().completed,
    [unassignedOpening],
  );

  assert.deepEqual(
    restored.getUnassigned().pending,
    [],
  );
});

test("TP-045 guest and unassigned progress remain isolated", () => {
  const f = unassignedFixture();

  f.store.recordGuest([
    unassignedOpening,
  ]);

  f.store.recordUnassigned([
    unassignedRedirect,
  ]);

  assert.deepEqual(
    f.store.getGuest().completed,
    [unassignedOpening],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [unassignedRedirect],
  );
});

test("TP-046 account and unassigned progress remain isolated", () => {
  const f = unassignedFixture();

  f.store.recordAccount(
    unassignedAccountA,
    [unassignedOpening],
  );

  f.store.recordAccount(
    unassignedAccountB,
    [unassignedRedirect],
  );

  f.store.recordUnassigned([
    unassignedClaim,
  ]);

  assert.deepEqual(
    f.store.getAccount(unassignedAccountA).completed,
    [unassignedOpening],
  );

  assert.deepEqual(
    f.store.getAccount(unassignedAccountB).completed,
    [unassignedRedirect],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [unassignedClaim],
  );
});

test("TP-047 legacy and unassigned progress remain isolated", () => {
  const f = unassignedFixture();

  f.storage.setItem(
    TRAINING_STORAGE_KEYS.v1,
    JSON.stringify([unassignedOpening]),
  );

  f.store.migrateLegacy();

  f.store.recordUnassigned([
    unassignedRedirect,
  ]);

  assert.deepEqual(
    f.store.getLegacy().completed,
    [unassignedOpening],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [unassignedRedirect],
  );

  assert.deepEqual(
    JSON.parse(
      f.storage.getItem(TRAINING_STORAGE_KEYS.v1),
    ),
    [unassignedOpening],
  );
});

test("TP-048 imports only selected unassigned completions", () => {
  const f = unassignedFixture();

  f.store.recordUnassigned([
    unassignedOpening,
    unassignedRedirect,
  ]);

  const imported = f.store.importProgress(
    unassignedAccountA,
    "unassigned",
    [unassignedOpening],
  );

  assert.deepEqual(
    imported.completed,
    [unassignedOpening],
  );

  assert.deepEqual(
    imported.pending,
    [unassignedOpening],
  );

  assert.deepEqual(
    f.store.getAccount(unassignedAccountB).completed,
    [],
  );
});

test("TP-049 unavailable unassigned identifiers cannot be imported", () => {
  const f = unassignedFixture();

  f.store.recordUnassigned([
    unassignedOpening,
  ]);

  const imported = f.store.importProgress(
    unassignedAccountA,
    "unassigned",
    [
      unassignedOpening,
      unassignedRedirect,
      "../invalid",
    ],
  );

  assert.deepEqual(
    imported.completed,
    [unassignedOpening],
  );

  assert.deepEqual(
    imported.pending,
    [unassignedOpening],
  );
});

test("TP-050 importing preserves unassigned source records", () => {
  const f = unassignedFixture();

  f.store.recordUnassigned([
    unassignedOpening,
    unassignedRedirect,
  ]);

  const before = f.storage.getItem(
    TRAINING_STORAGE_KEYS.unassigned,
  );

  f.store.importProgress(
    unassignedAccountA,
    "unassigned",
    [unassignedOpening],
  );

  assert.equal(
    f.storage.getItem(
      TRAINING_STORAGE_KEYS.unassigned,
    ),
    before,
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [
      unassignedOpening,
      unassignedRedirect,
    ],
  );

  assert.deepEqual(
    f.store.getUnassigned().pending,
    [],
  );
});

test("TP-051 empty import does not perform a storage write", () => {
  const f = unassignedFixture();

  f.store.recordUnassigned([
    unassignedOpening,
  ]);

  f.store.recordAccount(
    unassignedAccountA,
    [unassignedRedirect],
  );

  const previous = f.store.getAccount(
    unassignedAccountA,
  );

  const before = f.writes.length;

  const empty = f.store.importProgress(
    unassignedAccountA,
    "unassigned",
    [],
  );

  assert.deepEqual(empty, previous);
  assert.equal(f.writes.length, before);

  const unavailable = f.store.importProgress(
    unassignedAccountA,
    "unassigned",
    [unassignedClaim],
  );

  assert.deepEqual(unavailable, previous);
  assert.equal(f.writes.length, before);
});

test("TP-052 malformed unassigned storage is not overwritten", () => {
  const f = unassignedFixture();

  for (const malformed of [
    "{invalid-json",
    JSON.stringify({
      version: 1,
      completed: [],
      pending: [],
    }),
    JSON.stringify({
      version: 2,
      completed: "invalid",
      pending: [],
    }),
  ]) {
    f.storage.setItem(
      TRAINING_STORAGE_KEYS.unassigned,
      malformed,
    );

    assert.throws(() => {
      f.store.getUnassigned();
    });

    assert.throws(() => {
      f.store.recordUnassigned([
        unassignedOpening,
      ]);
    });

    assert.equal(
      f.storage.getItem(
        TRAINING_STORAGE_KEYS.unassigned,
      ),
      malformed,
    );
  }
});

test("TP-053 unassigned storage write failures propagate", () => {
  const store = new TrainingProgressStore({
    getItem() {
      return null;
    },

    setItem() {
      throw new Error("Storage quota exceeded");
    },
  });

  assert.throws(
    () => {
      store.recordUnassigned([
        unassignedOpening,
      ]);
    },
    /Storage quota exceeded/,
  );
});

test("TP-054 preserves daily and puzzle completions together without attribution", () => {
  const f = unassignedFixture();

  const ids = [
    "puzzle:safe-destination",
    "daily:2026-11-30",
  ];

  f.store.recordUnassigned(ids);

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [...ids].sort(),
  );

  assert.deepEqual(
    f.store.getUnassigned().pending,
    [],
  );

  assert.deepEqual(
    f.store.getGuest().completed,
    [],
  );

  assert.deepEqual(
    f.store.getAccount(unassignedAccountA).completed,
    [],
  );

  assert.equal(f.writes.length, 1);
});
