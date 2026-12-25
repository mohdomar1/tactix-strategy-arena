import test from "node:test";
import assert from "node:assert/strict";

import {
  TrainingProgressController,
  MAX_TRAINING_SYNC_SUBMISSIONS,
} from "../dist-lib/client/training-controller.js";

import {
  TrainingProgressStore,
  TRAINING_STORAGE_KEYS,
  accountStorageKey,
} from "../dist-lib/client/training-progress.js";
import {
  TrainingCompletionJournal,
  TRAINING_JOURNAL_KEY,
} from "../dist-lib/client/training-journal.js";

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

const sitesAccount = {
  provider: "sites",
  userId: "account-a",
};

const guest = {
  kind: "guest",
  identity: {
    provider: "local",
    userId: null,
  },
};

const opening = "lesson:opening";
const redirect = "lesson:redirect";
const claim = "lesson:claim";

function accountIdentity(account = accountA) {
  return {
    kind: "account",
    account,
  };
}

function unknownIdentity(reason = "network") {
  return {
    kind: "unknown",
    reason,
  };
}

function success(completed = []) {
  return {
    ok: true,
    status: 200,
    completed,
  };
}

function failure(reason, status) {
  return {
    ok: false,
    reason,
    ...(status !== undefined ? { status } : {}),
  };
}

function deferred() {
  let resolve;

  const promise = new Promise((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

function fixture(options = {}) {
  const map = new Map();

  const storage = options.storage ?? {
    getItem(key) {
      return map.get(key) ?? null;
    },

    setItem(key, value) {
      map.set(key, value);
    },
  };

  const store = new TrainingProgressStore(storage);

  const abort = new AbortController();

  const calls = [];
  const snapshots = [];

  const api = {
    async loadCompleted(account) {
      calls.push({
        method: "GET",
        account: { ...account },
      });

      return options.load
        ? options.load(account)
        : success();
    },

    async recordCompleted(account, id) {
      calls.push({
        method: "POST",
        account: { ...account },
        id,
      });

      return options.record
        ? options.record(account, id)
        : success([id]);
    },
  };

  const controller = new TrainingProgressController({
    storage,
    signal: abort.signal,
    api,

    resolveIdentity:
      options.resolveIdentity ??
      (async () => options.identity ?? accountIdentity()),

    onChange(snapshot) {
      snapshots.push(snapshot);
      options.onChange?.(snapshot);
    },
  });

  return {
    controller,
    store,
    storage,
    map,
    abort,
    calls,
    snapshots,
  };
}

// ============================================================
// Initialization — TC-001 to TC-008
// ============================================================

test("TC-001 controller starts idle with empty progress", () => {
  const f = fixture();

  const snapshot = f.controller.getSnapshot();

  assert.equal(snapshot.status, "idle");
  assert.deepEqual(snapshot.completed, []);
  assert.deepEqual(snapshot.pending, []);
  assert.equal(snapshot.identity.kind, "unknown");
});

test("TC-002 initializes confirmed guest progress", async () => {
  const f = fixture({ identity: guest });

  f.store.recordGuest([opening]);

  await f.controller.initialize();

  const snapshot = f.controller.getSnapshot();

  assert.deepEqual(snapshot.identity, guest);
  assert.equal(snapshot.status, "ready");
  assert.deepEqual(snapshot.completed, [opening]);
  assert.deepEqual(snapshot.pending, []);
  assert.deepEqual(f.calls, []);
});

test("TC-003 initializes authenticated account progress", async () => {
  const f = fixture();

  f.store.recordAccount(accountA, [opening]);

  await f.controller.initialize();

  const snapshot = f.controller.getSnapshot();

  assert.deepEqual(snapshot.identity, accountIdentity());
  assert.equal(snapshot.status, "ready");
  assert.deepEqual(snapshot.completed, [opening]);
  assert.deepEqual(snapshot.pending, [opening]);
});

test("TC-004 initializes Sites account progress", async () => {
  const f = fixture({
    identity: accountIdentity(sitesAccount),
  });

  f.store.recordAccount(sitesAccount, [redirect]);

  await f.controller.initialize();

  assert.deepEqual(
    f.controller.getSnapshot().completed,
    [redirect],
  );
});

test("TC-005 offline identity does not load account or guest progress", async () => {
  const f = fixture({
    identity: unknownIdentity(),
  });

  f.store.recordGuest([opening]);
  f.store.recordAccount(accountA, [redirect]);

  await f.controller.initialize();

  const snapshot = f.controller.getSnapshot();

  assert.equal(snapshot.status, "offline");
  assert.equal(snapshot.identity.kind, "unknown");
  assert.deepEqual(snapshot.completed, []);
  assert.deepEqual(snapshot.pending, []);
});

test("TC-006 invalid identity is reported explicitly", async () => {
  const f = fixture({
    identity: unknownIdentity("invalid"),
  });

  await f.controller.initialize();

  assert.equal(
    f.controller.getSnapshot().status,
    "identity-unavailable",
  );

  assert.deepEqual(f.calls, []);
});

test("TC-007 identity resolver rejection becomes offline status", async () => {
  const f = fixture({
    async resolveIdentity() {
      throw new Error("Network unavailable");
    },
  });

  await f.controller.initialize();

  assert.equal(
    f.controller.getSnapshot().status,
    "offline",
  );
});

test("TC-008 legacy migration preserves unassigned historical records", async () => {
  const f = fixture();

  f.storage.setItem(
    TRAINING_STORAGE_KEYS.v1,
    JSON.stringify([opening, redirect]),
  );

  await f.controller.initialize();

  assert.equal(
    f.controller.getSnapshot().legacyCount,
    2,
  );

  assert.deepEqual(
    f.controller.getSnapshot().completed,
    [],
  );

  assert.deepEqual(
    f.store.getLegacy().completed,
    [opening, redirect],
  );

  assert.deepEqual(
    JSON.parse(
      f.storage.getItem(TRAINING_STORAGE_KEYS.v1),
    ),
    [opening, redirect],
  );
});

// ============================================================
// Local recording — TC-009 to TC-016
// ============================================================

test("TC-009 records confirmed guest completion locally", async () => {
  const f = fixture({ identity: guest });

  await f.controller.initialize();

  assert.deepEqual(
    f.controller.recordCompletion([opening]),
    { ok: true, pending: false },
  );

  assert.deepEqual(
    f.store.getGuest().completed,
    [opening],
  );

  assert.deepEqual(f.store.getGuest().pending, []);
  assert.deepEqual(f.calls, []);
});

test("TC-010 records authenticated completion and pending upload", async () => {
  const f = fixture();

  await f.controller.initialize();

  assert.deepEqual(
    f.controller.recordCompletion([opening]),
    { ok: true, pending: true },
  );

  const saved = f.store.getAccount(accountA);

  assert.deepEqual(saved.completed, [opening]);
  assert.deepEqual(saved.pending, [opening]);
  assert.deepEqual(f.calls, []);
});

test("TC-011 prevents recording before initialization", () => {
  const f = fixture();

  assert.deepEqual(
    f.controller.recordCompletion([opening]),
    { ok: false, reason: "not-ready" },
  );

  assert.equal(f.map.size, 0);
});

test("TC-012 prevents unknown identity attribution", async () => {
  const f = fixture({
    identity: unknownIdentity(),
  });

  await f.controller.initialize();

  assert.deepEqual(
    f.controller.recordCompletion([opening]),
    { ok: false, reason: "identity-unavailable" },
  );

  assert.deepEqual(
    f.store.getGuest().completed,
    [],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );
});

test("TC-013 rejects invalid or empty completion identifiers", async () => {
  const f = fixture();

  await f.controller.initialize();

  for (const ids of [
    [],
    [""],
    [" "],
    [123],
    ["../invalid"],
    [opening, ""],
    ["a".repeat(81)],
  ]) {
    assert.deepEqual(
      f.controller.recordCompletion(ids),
      { ok: false, reason: "invalid-item" },
    );
  }

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );
});

test("TC-014 deduplicates repeated local completions", async () => {
  const f = fixture();

  await f.controller.initialize();

  f.controller.recordCompletion([opening, opening]);
  f.controller.recordCompletion([opening]);

  const saved = f.store.getAccount(accountA);

  assert.deepEqual(saved.completed, [opening]);
  assert.deepEqual(saved.pending, [opening]);
});

test("TC-015 records daily puzzle and daily date together locally", async () => {
  const f = fixture();

  await f.controller.initialize();

  const ids = [
    "puzzle:safe-destination",
    "daily:2026-11-30",
  ];

  assert.deepEqual(
    f.controller.recordCompletion(ids),
    { ok: true, pending: true },
  );

  const expected = [...ids].sort();

  const saved = f.store.getAccount(accountA);

  assert.deepEqual(saved.completed, expected);
  assert.deepEqual(saved.pending, expected);
});

test("TC-016 completion checks reflect locally recorded progress", async () => {
  const f = fixture();

  await f.controller.initialize();

  assert.equal(
    f.controller.isCompleted(opening),
    false,
  );

  f.controller.recordCompletion([opening]);

  assert.equal(
    f.controller.isCompleted(opening),
    true,
  );

  assert.equal(
    f.controller.isCompleted(redirect),
    false,
  );
});

// ============================================================
// Synchronization — TC-017 to TC-024
// ============================================================

test("TC-017 loads existing server progress", async () => {
  const f = fixture({
    load: async () => success([opening]),
  });

  await f.controller.initialize();
  await f.controller.synchronize();

  assert.deepEqual(
    f.controller.getSnapshot().completed,
    [opening],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [opening],
  );

  assert.equal(f.calls.length, 1);
});

test("TC-018 merges local and server completions", async () => {
  const f = fixture({
    load: async () => success([redirect]),
    record: async () => success([opening, redirect]),
  });

  await f.controller.initialize();

  f.controller.recordCompletion([opening]);

  await f.controller.synchronize();

  assert.deepEqual(
    f.controller.getSnapshot().completed,
    [opening, redirect],
  );

  assert.deepEqual(
    f.controller.getSnapshot().pending,
    [],
  );
});

test("TC-019 saves locally before submitting server requests", async () => {
  const f = fixture({
    async record(account, id) {
      const saved = f.store.getAccount(account);

      assert.ok(saved.completed.includes(id));
      assert.ok(saved.pending.includes(id));

      return success([id]);
    },
  });

  await f.controller.initialize();

  f.controller.recordCompletion([opening]);

  await f.controller.synchronize();

  assert.equal(f.calls[0].method, "GET");
  assert.equal(f.calls[1].method, "POST");
  assert.equal(f.calls[1].id, opening);

  assert.equal(
    f.controller.getSnapshot().status,
    "ready",
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [],
  );
});

test("TC-020 skips POST when server already acknowledges completion", async () => {
  const f = fixture({
    load: async () => success([opening]),
  });

  await f.controller.initialize();

  f.controller.recordCompletion([opening]);

  await f.controller.synchronize();

  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].method, "GET");

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [],
  );
});

test("TC-021 synchronizes multiple pending completions", async () => {
  const remote = new Set();

  const f = fixture({
    async record(account, id) {
      remote.add(id);

      return success([...remote]);
    },
  });

  await f.controller.initialize();

  f.controller.recordCompletion([opening, redirect, claim]);

  await f.controller.synchronize();

  assert.equal(
    f.calls.filter((x) => x.method === "POST").length,
    3,
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [claim, opening, redirect],
  );
});

test("TC-022 guest synchronization performs no network requests", async () => {
  const f = fixture({ identity: guest });

  await f.controller.initialize();

  f.controller.recordCompletion([opening]);

  await f.controller.synchronize();

  assert.deepEqual(f.calls, []);
});

test("TC-023 unknown identity synchronization performs no network requests", async () => {
  const f = fixture({
    identity: unknownIdentity(),
  });

  await f.controller.initialize();
  await f.controller.synchronize();

  assert.deepEqual(f.calls, []);
});

test("TC-024 restores persisted pending progress in a new controller", async () => {
  const first = fixture();

  await first.controller.initialize();

  first.controller.recordCompletion([opening]);

  first.abort.abort();

  const second = fixture({
    storage: first.storage,
  });

  await second.controller.initialize();

  assert.deepEqual(
    second.controller.getSnapshot().pending,
    [opening],
  );

  await second.controller.synchronize();

  assert.deepEqual(
    second.store.getAccount(accountA).pending,
    [],
  );

  assert.deepEqual(
    second.store.getAccount(accountA).completed,
    [opening],
  );
});

// ============================================================
// Failure handling — TC-025 to TC-031
// ============================================================

test("TC-025 network failure during GET preserves pending records", async () => {
  const f = fixture({
    load: async () => failure("network"),
  });

  await f.controller.initialize();

  f.controller.recordCompletion([opening]);

  await f.controller.synchronize();

  assert.equal(
    f.controller.getSnapshot().status,
    "offline",
  );

  assert.equal(
    f.controller.getSnapshot().failure,
    "network",
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening],
  );

  assert.equal(f.calls.length, 1);
});

test("TC-026 network failure during POST preserves pending records", async () => {
  const f = fixture({
    record: async () => failure("network"),
  });

  await f.controller.initialize();

  f.controller.recordCompletion([opening]);

  await f.controller.synchronize();

  assert.equal(
    f.controller.getSnapshot().status,
    "offline",
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening],
  );

  assert.equal(f.calls.length, 2);
});

test("TC-027 rate limiting preserves pending progress", async () => {
  const f = fixture({
    record: async () => failure("rate-limited", 429),
  });

  await f.controller.initialize();

  f.controller.recordCompletion([opening]);

  await f.controller.synchronize();

  assert.equal(
    f.controller.getSnapshot().status,
    "sync-error",
  );

  assert.equal(
    f.controller.getSnapshot().failure,
    "rate-limited",
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening],
  );
});

test("TC-028 malformed server response preserves pending progress", async () => {
  const f = fixture({
    record: async () =>
      failure("invalid-response", 200),
  });

  await f.controller.initialize();

  f.controller.recordCompletion([opening]);

  await f.controller.synchronize();

  assert.equal(
    f.controller.getSnapshot().failure,
    "invalid-response",
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening],
  );
});

test("TC-029 unacknowledged completion remains pending", async () => {
  const f = fixture({
    record: async () =>
      failure("not-acknowledged", 200),
  });

  await f.controller.initialize();

  f.controller.recordCompletion([opening]);

  await f.controller.synchronize();

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening],
  );

  assert.equal(
    f.controller.getSnapshot().failure,
    "not-acknowledged",
  );
});

test("TC-030 partial acknowledgment retains remaining pending records", async () => {
  let submitted = 0;

  const f = fixture({
    async record(account, id) {
      submitted++;

      return submitted === 1
        ? success([id])
        : failure("network");
    },
  });

  await f.controller.initialize();

  f.controller.recordCompletion([opening, redirect]);

  await f.controller.synchronize();

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [opening, redirect],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [redirect],
  );

  assert.equal(
    f.controller.getSnapshot().status,
    "offline",
  );
});

test("TC-031 explicit synchronization retry clears acknowledged pending records", async () => {
  let online = false;

  const f = fixture({
    async load() {
      return online
        ? success()
        : failure("network");
    },
  });

  await f.controller.initialize();

  f.controller.recordCompletion([opening]);

  await f.controller.synchronize();

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening],
  );

  online = true;

  await f.controller.synchronize();

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [],
  );

  assert.equal(
    f.controller.getSnapshot().status,
    "ready",
  );

  assert.equal(
    f.controller.getSnapshot().failure,
    null,
  );
});

// ============================================================
// Account isolation — TC-032 to TC-035
// ============================================================

test("TC-032 Account A progress is not loaded for Account B", async () => {
  const f = fixture({
    identity: accountIdentity(accountB),
  });

  f.store.recordAccount(accountA, [opening]);
  f.store.recordAccount(accountB, [redirect]);

  await f.controller.initialize();

  assert.deepEqual(
    f.controller.getSnapshot().completed,
    [redirect],
  );

  assert.equal(
    f.controller.isCompleted(opening),
    false,
  );
});

test("TC-033 guest and account progress remain separate", async () => {
  const f = fixture();

  f.store.recordGuest([opening]);
  f.store.recordAccount(accountA, [redirect]);

  await f.controller.initialize();

  assert.deepEqual(
    f.controller.getSnapshot().completed,
    [redirect],
  );

  assert.deepEqual(
    f.store.getGuest().completed,
    [opening],
  );
});

test("TC-034 account conflict hides stale progress without deleting it", async () => {
  const f = fixture({
    load: async () =>
      failure("account-changed", 409),
  });

  await f.controller.initialize();

  f.controller.recordCompletion([opening]);

  await f.controller.synchronize();

  const snapshot = f.controller.getSnapshot();

  assert.equal(snapshot.status, "account-changed");
  assert.equal(snapshot.identity.kind, "unknown");
  assert.deepEqual(snapshot.completed, []);
  assert.deepEqual(snapshot.pending, []);

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening],
  );

  assert.deepEqual(
    f.controller.recordCompletion([redirect]),
    { ok: false, reason: "identity-unavailable" },
  );
});

test("TC-035 sign-out hides account progress without moving it to guest storage", async () => {
  const f = fixture({
    record: async () =>
      failure("unauthenticated", 401),
  });

  await f.controller.initialize();

  f.controller.recordCompletion([opening]);

  await f.controller.synchronize();

  assert.equal(
    f.controller.getSnapshot().status,
    "account-changed",
  );

  assert.deepEqual(
    f.controller.getSnapshot().completed,
    [],
  );

  assert.deepEqual(
    f.store.getGuest().completed,
    [],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening],
  );
});

// ============================================================
// Concurrency and cancellation — TC-036 to TC-040
// ============================================================

test("TC-036 concurrent initialization shares one identity request", async () => {
  let identityCalls = 0;

  const wait = deferred();

  const f = fixture({
    async resolveIdentity() {
      identityCalls++;

      return wait.promise;
    },
  });

  const first = f.controller.initialize();
  const second = f.controller.initialize();

  assert.equal(first, second);

  wait.resolve(accountIdentity());

  await Promise.all([first, second]);

  assert.equal(identityCalls, 1);

  assert.equal(
    f.controller.getSnapshot().status,
    "ready",
  );
});

test("TC-037 overlapping synchronization shares one active operation", async () => {
  const wait = deferred();

  const f = fixture({
    load: async () => wait.promise,
  });

  await f.controller.initialize();

  f.controller.recordCompletion([opening]);

  const first = f.controller.synchronize();
  const second = f.controller.synchronize();

  assert.equal(first, second);

  wait.resolve(success());

  await Promise.all([first, second]);

  assert.equal(
    f.calls.filter((x) => x.method === "GET").length,
    1,
  );

  assert.equal(
    f.calls.filter((x) => x.method === "POST").length,
    1,
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [],
  );
});

test("TC-038 cancellation before initialization prevents identity requests", async () => {
  let identityCalls = 0;

  const f = fixture({
    async resolveIdentity() {
      identityCalls++;

      return accountIdentity();
    },
  });

  f.abort.abort();

  await f.controller.initialize();

  assert.equal(identityCalls, 0);

  assert.equal(
    f.controller.getSnapshot().status,
    "disposed",
  );

  assert.deepEqual(f.snapshots, []);
});

test("TC-039 canceled initialization does not publish late identity results", async () => {
  const wait = deferred();
  const started = deferred();

  const f = fixture({
    async resolveIdentity() {
      started.resolve();

      return wait.promise;
    },
  });

  const task = f.controller.initialize();

  await started.promise;

  const before = f.snapshots.length;

  f.abort.abort();

  wait.resolve(accountIdentity());

  await task;

  assert.equal(f.snapshots.length, before);

  assert.equal(
    f.controller.getSnapshot().status,
    "disposed",
  );
});

test("TC-040 cancellation during POST preserves pending records", async () => {
  const wait = deferred();
  const started = deferred();

  const f = fixture({
    async record() {
      started.resolve();

      return wait.promise;
    },
  });

  await f.controller.initialize();

  f.controller.recordCompletion([opening]);

  const task = f.controller.synchronize();

  await started.promise;

  const before = f.snapshots.length;

  f.abort.abort();

  wait.resolve(success([opening]));

  await task;

  assert.equal(f.snapshots.length, before);

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening],
  );

  assert.equal(
    f.controller.getSnapshot().status,
    "disposed",
  );

  assert.deepEqual(
    f.controller.recordCompletion([redirect]),
    { ok: false, reason: "aborted" },
  );
});

// ============================================================
// Snapshot integrity — TC-041 to TC-043
// ============================================================

test("TC-041 returned snapshot arrays cannot modify controller progress", async () => {
  const f = fixture();

  await f.controller.initialize();

  f.controller.recordCompletion([opening]);

  const snapshot = f.controller.getSnapshot();

  snapshot.completed.push(redirect);
  snapshot.pending.length = 0;

  const current = f.controller.getSnapshot();

  assert.deepEqual(current.completed, [opening]);
  assert.deepEqual(current.pending, [opening]);
});

test("TC-042 returned snapshot identity is an independent copy", async () => {
  const f = fixture();

  await f.controller.initialize();

  const snapshot = f.controller.getSnapshot();

  snapshot.identity.account.userId = "modified";

  assert.deepEqual(
    f.controller.getSnapshot().identity,
    accountIdentity(),
  );
});

test("TC-043 notifications report initialization and synchronization status", async () => {
  const f = fixture();

  await f.controller.initialize();

  f.controller.recordCompletion([opening]);

  await f.controller.synchronize();

  const statuses = f.snapshots.map(
    (snapshot) => snapshot.status,
  );

  assert.equal(statuses[0], "loading");

  assert.ok(statuses.includes("ready"));
  assert.ok(statuses.includes("syncing"));

  assert.equal(statuses.at(-1), "ready");

  assert.deepEqual(
    f.snapshots.at(-1).pending,
    [],
  );
});

// ============================================================
// Storage failures — TC-044 to TC-046
// ============================================================

test("TC-044 initialization reports local storage read failure", async () => {
  const f = fixture({
    storage: {
      getItem() {
        throw new Error("Storage unavailable");
      },

      setItem() {},
    },
  });

  await f.controller.initialize();

  assert.equal(
    f.controller.getSnapshot().status,
    "storage-error",
  );

  assert.deepEqual(f.calls, []);
});

test("TC-045 failed local completion write is reported explicitly", async () => {
  const f = fixture({
    storage: {
      getItem() {
        return null;
      },

      setItem() {
        throw new Error("Storage quota exceeded");
      },
    },
  });

  await f.controller.initialize();

  assert.deepEqual(
    f.controller.recordCompletion([opening]),
    { ok: false, reason: "storage-error" },
  );

  assert.equal(
    f.controller.getSnapshot().status,
    "storage-error",
  );

  assert.equal(
    f.controller.isCompleted(opening),
    false,
  );

  assert.deepEqual(f.calls, []);
});

test("TC-046 failed reconciliation write retains pending progress", async () => {
  const map = new Map();

  let failWrites = false;

  const storage = {
    getItem(key) {
      return map.get(key) ?? null;
    },

    setItem(key, value) {
      if (
        failWrites &&
        key === accountStorageKey(accountA)
      ) {
        throw new Error("Storage write failed");
      }

      map.set(key, value);
    },
  };

  const f = fixture({
    storage,

    async record(account, id) {
      failWrites = true;

      return success([id]);
    },
  });

  await f.controller.initialize();

  f.controller.recordCompletion([opening]);

  await f.controller.synchronize();

  assert.equal(
    f.controller.getSnapshot().status,
    "storage-error",
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [opening],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening],
  );
});


// ============================================================
// Identity refresh and recovery — TC-047 to TC-062
// ============================================================

test("TC-047 explicit refresh resolves identity again", async () => {
  let identityCalls = 0;

  const f = fixture({
    async resolveIdentity() {
      identityCalls++;

      return accountIdentity();
    },
  });

  await f.controller.initialize();

  assert.equal(identityCalls, 1);

  await f.controller.initialize();

  assert.equal(identityCalls, 1);

  await f.controller.refreshIdentity();

  assert.equal(identityCalls, 2);

  assert.equal(
    f.controller.getSnapshot().status,
    "ready",
  );
});

test("TC-048 recovers from offline identity to authenticated account", async () => {
  let identity = unknownIdentity();

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  f.store.recordAccount(accountA, [opening]);

  await f.controller.initialize();

  assert.equal(
    f.controller.getSnapshot().status,
    "offline",
  );

  assert.deepEqual(
    f.controller.getSnapshot().completed,
    [],
  );

  identity = accountIdentity(accountA);

  await f.controller.refreshIdentity();

  const snapshot = f.controller.getSnapshot();

  assert.equal(snapshot.status, "ready");

  assert.deepEqual(
    snapshot.identity,
    accountIdentity(accountA),
  );

  assert.deepEqual(snapshot.completed, [opening]);
  assert.deepEqual(snapshot.pending, [opening]);
});

test("TC-049 recovers from offline identity to confirmed guest", async () => {
  let identity = unknownIdentity();

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  f.store.recordGuest([opening]);

  await f.controller.initialize();

  assert.equal(
    f.controller.getSnapshot().status,
    "offline",
  );

  identity = guest;

  await f.controller.refreshIdentity();

  const snapshot = f.controller.getSnapshot();

  assert.deepEqual(snapshot.identity, guest);
  assert.equal(snapshot.status, "ready");
  assert.deepEqual(snapshot.completed, [opening]);
  assert.deepEqual(snapshot.pending, []);

  assert.deepEqual(f.calls, []);
});

test("TC-050 guest-to-account refresh preserves progress isolation", async () => {
  let identity = guest;

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  f.store.recordGuest([opening]);

  f.store.recordAccount(
    accountA,
    [redirect],
  );

  await f.controller.initialize();

  assert.deepEqual(
    f.controller.getSnapshot().completed,
    [opening],
  );

  identity = accountIdentity(accountA);

  await f.controller.refreshIdentity();

  assert.deepEqual(
    f.controller.getSnapshot().completed,
    [redirect],
  );

  assert.equal(
    f.controller.isCompleted(opening),
    false,
  );

  assert.deepEqual(
    f.store.getGuest().completed,
    [opening],
  );
});

test("TC-051 account-to-guest refresh preserves account pending records", async () => {
  let identity = accountIdentity(accountA);

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  f.store.recordGuest([redirect]);

  await f.controller.initialize();

  f.controller.recordCompletion([opening]);

  identity = guest;

  await f.controller.refreshIdentity();

  const snapshot = f.controller.getSnapshot();

  assert.deepEqual(snapshot.identity, guest);

  assert.deepEqual(
    snapshot.completed,
    [redirect],
  );

  assert.deepEqual(snapshot.pending, []);

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening],
  );

  assert.deepEqual(
    f.store.getGuest().completed,
    [redirect],
  );
});

test("TC-052 account switching loads only the newly verified account", async () => {
  let identity = accountIdentity(accountA);

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  f.store.recordAccount(accountA, [opening]);
  f.store.recordAccount(accountB, [redirect]);

  await f.controller.initialize();

  assert.deepEqual(
    f.controller.getSnapshot().completed,
    [opening],
  );

  identity = accountIdentity(accountB);

  await f.controller.refreshIdentity();

  const snapshot = f.controller.getSnapshot();

  assert.deepEqual(
    snapshot.identity,
    accountIdentity(accountB),
  );

  assert.deepEqual(snapshot.completed, [redirect]);
  assert.deepEqual(snapshot.pending, [redirect]);

  assert.equal(
    f.controller.isCompleted(opening),
    false,
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening],
  );
});

test("TC-053 authentication provider changes preserve storage isolation", async () => {
  let identity = accountIdentity(accountA);

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  f.store.recordAccount(accountA, [opening]);

  f.store.recordAccount(
    sitesAccount,
    [redirect],
  );

  await f.controller.initialize();

  identity = accountIdentity(sitesAccount);

  await f.controller.refreshIdentity();

  assert.deepEqual(
    f.controller.getSnapshot().identity,
    accountIdentity(sitesAccount),
  );

  assert.deepEqual(
    f.controller.getSnapshot().completed,
    [redirect],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [opening],
  );
});

test("TC-054 refresh immediately hides stale identity and progress", async () => {
  let first = true;

  const wait = deferred();

  const f = fixture({
    async resolveIdentity() {
      if (first) {
        first = false;

        return accountIdentity(accountA);
      }

      return wait.promise;
    },
  });

  f.store.recordAccount(accountA, [opening]);

  await f.controller.initialize();

  const refresh = f.controller.refreshIdentity();

  const snapshot = f.controller.getSnapshot();

  assert.equal(snapshot.status, "loading");
  assert.equal(snapshot.identity.kind, "unknown");

  assert.deepEqual(snapshot.completed, []);
  assert.deepEqual(snapshot.pending, []);

  assert.equal(
    f.controller.isCompleted(opening),
    false,
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [opening],
  );

  wait.resolve(accountIdentity(accountB));

  await refresh;

  assert.deepEqual(
    f.controller.getSnapshot().identity,
    accountIdentity(accountB),
  );
});

test("TC-055 concurrent identity refresh calls share one operation", async () => {
  let identityCalls = 0;

  const wait = deferred();

  const f = fixture({
    async resolveIdentity() {
      identityCalls++;

      if (identityCalls === 1) {
        return accountIdentity(accountA);
      }

      return wait.promise;
    },
  });

  await f.controller.initialize();

  const first = f.controller.refreshIdentity();
  const second = f.controller.refreshIdentity();

  assert.equal(first, second);

  wait.resolve(accountIdentity(accountB));

  await Promise.all([first, second]);

  assert.equal(identityCalls, 2);

  assert.deepEqual(
    f.controller.getSnapshot().identity,
    accountIdentity(accountB),
  );
});

test("TC-056 failed identity refresh hides progress without deleting account records", async () => {
  let identity = accountIdentity(accountA);

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  await f.controller.initialize();

  f.controller.recordCompletion([opening]);

  identity = unknownIdentity("network");

  await f.controller.refreshIdentity();

  const snapshot = f.controller.getSnapshot();

  assert.equal(snapshot.status, "offline");
  assert.equal(snapshot.identity.kind, "unknown");

  assert.deepEqual(snapshot.completed, []);
  assert.deepEqual(snapshot.pending, []);

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [opening],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening],
  );
});

test("TC-057 identity refresh recovers after an account conflict", async () => {
  let identity = accountIdentity(accountA);

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },

    async load(account) {
      return account.userId === accountA.userId
        ? failure("account-changed", 409)
        : success([redirect]);
    },
  });

  await f.controller.initialize();

  f.controller.recordCompletion([opening]);

  await f.controller.synchronize();

  assert.equal(
    f.controller.getSnapshot().status,
    "account-changed",
  );

  identity = accountIdentity(accountB);

  await f.controller.refreshIdentity();

  await f.controller.synchronize();

  const snapshot = f.controller.getSnapshot();

  assert.equal(snapshot.status, "ready");

  assert.deepEqual(
    snapshot.identity,
    accountIdentity(accountB),
  );

  assert.deepEqual(snapshot.completed, [redirect]);

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening],
  );
});

test("TC-058 delayed GET from Account A cannot replace Account B progress", async () => {
  let identity = accountIdentity(accountA);

  const wait = deferred();
  const started = deferred();

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },

    async load() {
      started.resolve();

      return wait.promise;
    },
  });

  f.store.recordAccount(accountA, [opening]);
  f.store.recordAccount(accountB, [redirect]);

  await f.controller.initialize();

  const synchronization =
    f.controller.synchronize();

  await started.promise;

  identity = accountIdentity(accountB);

  await f.controller.refreshIdentity();

  const before = f.snapshots.length;

  wait.resolve(success([opening, claim]));

  await synchronization;

  const snapshot = f.controller.getSnapshot();

  assert.deepEqual(
    snapshot.identity,
    accountIdentity(accountB),
  );

  assert.deepEqual(snapshot.completed, [redirect]);

  assert.deepEqual(
    f.store.getAccount(accountB).completed,
    [redirect],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [opening],
  );

  assert.equal(f.snapshots.length, before);

  assert.equal(
    f.calls.filter((call) => call.method === "POST").length,
    0,
  );
});

test("TC-059 delayed POST acknowledgment cannot affect a newly selected account", async () => {
  let identity = accountIdentity(accountA);

  const wait = deferred();
  const started = deferred();

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },

    async record() {
      started.resolve();

      return wait.promise;
    },
  });

  f.store.recordAccount(accountB, [redirect]);

  await f.controller.initialize();

  f.controller.recordCompletion([opening]);

  const synchronization =
    f.controller.synchronize();

  await started.promise;

  identity = accountIdentity(accountB);

  await f.controller.refreshIdentity();

  const before = f.snapshots.length;

  wait.resolve(success([opening]));

  await synchronization;

  assert.deepEqual(
    f.controller.getSnapshot().identity,
    accountIdentity(accountB),
  );

  assert.deepEqual(
    f.controller.getSnapshot().completed,
    [redirect],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening],
  );

  assert.deepEqual(
    f.store.getAccount(accountB).pending,
    [redirect],
  );

  assert.equal(f.snapshots.length, before);
});

test("TC-060 outdated synchronization failure cannot invalidate the current account", async () => {
  let identity = accountIdentity(accountA);

  const wait = deferred();
  const started = deferred();

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },

    async load() {
      started.resolve();

      return wait.promise;
    },
  });

  f.store.recordAccount(accountB, [redirect]);

  await f.controller.initialize();

  const synchronization =
    f.controller.synchronize();

  await started.promise;

  identity = accountIdentity(accountB);

  await f.controller.refreshIdentity();

  const before = f.snapshots.length;

  wait.resolve(
    failure("account-changed", 409),
  );

  await synchronization;

  const snapshot = f.controller.getSnapshot();

  assert.equal(snapshot.status, "ready");

  assert.deepEqual(
    snapshot.identity,
    accountIdentity(accountB),
  );

  assert.deepEqual(snapshot.completed, [redirect]);

  assert.equal(snapshot.failure, null);

  assert.equal(f.snapshots.length, before);
});

test("TC-061 canceled identity refresh cannot publish late identity results", async () => {
  let first = true;

  const wait = deferred();
  const started = deferred();

  const f = fixture({
    async resolveIdentity() {
      if (first) {
        first = false;

        return accountIdentity(accountA);
      }

      started.resolve();

      return wait.promise;
    },
  });

  await f.controller.initialize();

  const refresh = f.controller.refreshIdentity();

  await started.promise;

  const before = f.snapshots.length;

  f.abort.abort();

  wait.resolve(accountIdentity(accountB));

  await refresh;

  const snapshot = f.controller.getSnapshot();

  assert.equal(snapshot.status, "disposed");
  assert.deepEqual(snapshot.completed, []);
  assert.deepEqual(snapshot.pending, []);

  assert.equal(f.snapshots.length, before);

  assert.equal(
    f.controller.isCompleted(opening),
    false,
  );
});

test("TC-062 identity recovery never automatically imports unassigned progress", async () => {
  let identity = unknownIdentity();

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  f.store.recordUnassigned([opening]);
  f.store.recordGuest([redirect]);

  f.storage.setItem(
    TRAINING_STORAGE_KEYS.v1,
    JSON.stringify([claim]),
  );

  await f.controller.initialize();

  identity = accountIdentity(accountA);

  await f.controller.refreshIdentity();

  await f.controller.synchronize();

  const snapshot = f.controller.getSnapshot();

  assert.equal(snapshot.status, "ready");
  assert.deepEqual(snapshot.completed, []);
  assert.deepEqual(snapshot.pending, []);

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );

  assert.deepEqual(
    f.store.getGuest().completed,
    [redirect],
  );

  assert.deepEqual(
    f.store.getLegacy().completed,
    [claim],
  );

  assert.equal(
    f.calls.filter((call) => call.method === "POST").length,
    0,
  );
});


// ============================================================
// Safe completion attribution — TC-063 to TC-086
// ============================================================

test("TC-063 freshly verified guest completion is saved to guest storage", async () => {
  let identityCalls = 0;

  const f = fixture({
    async resolveIdentity() {
      identityCalls++;

      return guest;
    },
  });

  await f.controller.initialize();

  const result =
    await f.controller.recordVerifiedCompletion([
      opening,
    ]);

  assert.deepEqual(result, {
    ok: true,
    destination: "guest",
    pending: false,
  });

  assert.equal(identityCalls, 2);

  assert.deepEqual(
    f.store.getGuest().completed,
    [opening],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [],
  );

  assert.deepEqual(f.calls, []);
});

test("TC-064 freshly verified account completion becomes pending", async () => {
  let identityCalls = 0;

  const f = fixture({
    async resolveIdentity() {
      identityCalls++;

      return accountIdentity(accountA);
    },
  });

  await f.controller.initialize();

  const result =
    await f.controller.recordVerifiedCompletion([
      opening,
    ]);

  assert.deepEqual(result, {
    ok: true,
    destination: "account",
    pending: true,
  });

  assert.equal(identityCalls, 2);

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [opening],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [],
  );

  assert.deepEqual(f.calls, []);
});

test("TC-065 verified Sites account uses provider-specific storage", async () => {
  const f = fixture({
    identity: accountIdentity(sitesAccount),
  });

  await f.controller.initialize();

  const result =
    await f.controller.recordVerifiedCompletion([
      opening,
    ]);

  assert.deepEqual(result, {
    ok: true,
    destination: "account",
    pending: true,
  });

  assert.deepEqual(
    f.store.getAccount(sitesAccount).pending,
    [opening],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );
});

test("TC-066 completion before initialization is preserved as unassigned", async () => {
  let identityCalls = 0;

  const f = fixture({
    async resolveIdentity() {
      identityCalls++;

      return accountIdentity();
    },
  });

  const result =
    await f.controller.recordVerifiedCompletion([
      opening,
    ]);

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  assert.equal(identityCalls, 0);

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );

  assert.deepEqual(
    f.store.getGuest().completed,
    [],
  );
});

test("TC-067 unknown identity completion is preserved without attribution", async () => {
  const f = fixture({
    identity: unknownIdentity(),
  });

  await f.controller.initialize();

  const result =
    await f.controller.recordVerifiedCompletion([
      opening,
    ]);

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  assert.equal(
    f.controller.getSnapshot().unassignedCount,
    1,
  );

  assert.deepEqual(
    f.controller.getSnapshot().completed,
    [],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );

  assert.deepEqual(
    f.store.getUnassigned().pending,
    [],
  );
});

test("TC-068 completion during identity refresh remains unassigned", async () => {
  let first = true;

  const wait = deferred();

  const f = fixture({
    async resolveIdentity() {
      if (first) {
        first = false;

        return accountIdentity(accountA);
      }

      return wait.promise;
    },
  });

  await f.controller.initialize();

  const refresh =
    f.controller.refreshIdentity();

  const result =
    await f.controller.recordVerifiedCompletion([
      opening,
    ]);

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  wait.resolve(accountIdentity(accountB));

  await refresh;

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );

  assert.deepEqual(
    f.store.getAccount(accountB).completed,
    [],
  );

  assert.equal(
    f.controller.getSnapshot().unassignedCount,
    1,
  );
});

test("TC-069 changed account identity cannot receive a stale completion", async () => {
  let identity = accountIdentity(accountA);

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  f.store.recordAccount(accountA, [redirect]);
  f.store.recordAccount(accountB, [claim]);

  await f.controller.initialize();

  identity = accountIdentity(accountB);

  const result =
    await f.controller.recordVerifiedCompletion([
      opening,
    ]);

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  assert.equal(
    f.controller.getSnapshot().status,
    "account-changed",
  );

  assert.equal(
    f.controller.getSnapshot().identity.kind,
    "unknown",
  );

  assert.deepEqual(
    f.controller.getSnapshot().completed,
    [],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [redirect],
  );

  assert.deepEqual(
    f.store.getAccount(accountB).completed,
    [claim],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );
});

test("TC-070 guest-to-account change does not automatically assign completion", async () => {
  let identity = guest;

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  await f.controller.initialize();

  identity = accountIdentity(accountA);

  const result =
    await f.controller.recordVerifiedCompletion([
      opening,
    ]);

  assert.equal(result.ok, true);
  assert.equal(result.destination, "unassigned");

  assert.deepEqual(
    f.store.getGuest().completed,
    [],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );
});

test("TC-071 account sign-out does not move completion into guest storage", async () => {
  let identity = accountIdentity(accountA);

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  await f.controller.initialize();

  identity = guest;

  const result =
    await f.controller.recordVerifiedCompletion([
      opening,
    ]);

  assert.equal(result.ok, true);
  assert.equal(result.destination, "unassigned");

  assert.deepEqual(
    f.store.getGuest().completed,
    [],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );
});

test("TC-072 authentication provider mismatch preserves completion as unassigned", async () => {
  let identity = accountIdentity(accountA);

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  await f.controller.initialize();

  identity = accountIdentity(sitesAccount);

  const result =
    await f.controller.recordVerifiedCompletion([
      opening,
    ]);

  assert.equal(result.ok, true);
  assert.equal(result.destination, "unassigned");

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );

  assert.deepEqual(
    f.store.getAccount(sitesAccount).completed,
    [],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );
});

test("TC-073 network failure during verification preserves completion", async () => {
  let identity = accountIdentity(accountA);

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  f.store.recordAccount(accountA, [redirect]);

  await f.controller.initialize();

  identity = unknownIdentity("network");

  const result =
    await f.controller.recordVerifiedCompletion([
      opening,
    ]);

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  const snapshot = f.controller.getSnapshot();

  assert.equal(snapshot.status, "offline");
  assert.equal(snapshot.failure, "network");
  assert.equal(snapshot.identity.kind, "unknown");

  assert.deepEqual(snapshot.completed, []);

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [redirect],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );
});

test("TC-074 invalid fresh identity prevents automatic account attribution", async () => {
  let identity = accountIdentity(accountA);

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  await f.controller.initialize();

  identity = unknownIdentity("invalid");

  const result =
    await f.controller.recordVerifiedCompletion([
      opening,
    ]);

  assert.equal(result.ok, true);
  assert.equal(result.destination, "unassigned");

  assert.equal(
    f.controller.getSnapshot().status,
    "identity-unavailable",
  );

  assert.equal(
    f.controller.getSnapshot().failure,
    "identity-unavailable",
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );
});

test("TC-075 identity resolver rejection preserves unassigned completion", async () => {
  let first = true;

  const f = fixture({
    async resolveIdentity() {
      if (first) {
        first = false;

        return accountIdentity(accountA);
      }

      throw new Error("Connection unavailable");
    },
  });

  await f.controller.initialize();

  const result =
    await f.controller.recordVerifiedCompletion([
      opening,
    ]);

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  assert.equal(
    f.controller.getSnapshot().status,
    "offline",
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );
});

test("TC-076 identity generation change invalidates delayed completion verification", async () => {
  let identityCalls = 0;

  const wait = deferred();
  const started = deferred();

  const f = fixture({
    async resolveIdentity() {
      identityCalls++;

      if (identityCalls === 1) {
        return accountIdentity(accountA);
      }

      if (identityCalls === 2) {
        started.resolve();

        return wait.promise;
      }

      return accountIdentity(accountB);
    },
  });

  f.store.recordAccount(accountB, [redirect]);

  await f.controller.initialize();

  const recording =
    f.controller.recordVerifiedCompletion([
      opening,
    ]);

  await started.promise;

  await f.controller.refreshIdentity();

  wait.resolve(accountIdentity(accountA));

  const result = await recording;

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  assert.deepEqual(
    f.controller.getSnapshot().identity,
    accountIdentity(accountB),
  );

  assert.deepEqual(
    f.controller.getSnapshot().completed,
    [redirect],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );
});

test("TC-077 navigation during verification preserves completion without late notifications", async () => {
  let first = true;

  const wait = deferred();
  const started = deferred();

  const f = fixture({
    async resolveIdentity() {
      if (first) {
        first = false;

        return accountIdentity(accountA);
      }

      started.resolve();

      return wait.promise;
    },
  });

  await f.controller.initialize();

  const recording =
    f.controller.recordVerifiedCompletion([
      opening,
    ]);

  await started.promise;

  const before = f.snapshots.length;

  f.abort.abort();

  wait.resolve(unknownIdentity("aborted"));

  const result = await recording;

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );

  assert.equal(f.snapshots.length, before);

  assert.equal(
    f.controller.getSnapshot().status,
    "disposed",
  );
});

test("TC-078 already disposed controller rejects new completion recording", async () => {
  const f = fixture();

  await f.controller.initialize();

  f.abort.abort();

  const result =
    await f.controller.recordVerifiedCompletion([
      opening,
    ]);

  assert.deepEqual(result, {
    ok: false,
    reason: "aborted",
  });

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );
});

test("TC-079 verified recording rejects invalid completion identifiers", async () => {
  let identityCalls = 0;

  const f = fixture({
    async resolveIdentity() {
      identityCalls++;

      return accountIdentity();
    },
  });

  await f.controller.initialize();

  for (const ids of [
    [],
    [""],
    [" "],
    [123],
    [null],
    ["../invalid"],
    [opening, ""],
    ["a".repeat(81)],
  ]) {
    assert.deepEqual(
      await f.controller.recordVerifiedCompletion(ids),
      {
        ok: false,
        reason: "invalid-item",
      },
    );
  }

  assert.equal(identityCalls, 1);

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [],
  );
});

test("TC-080 repeated unassigned completions remain deduplicated", async () => {
  const f = fixture({
    identity: unknownIdentity(),
  });

  await f.controller.initialize();

  await f.controller.recordVerifiedCompletion([
    opening,
    opening,
  ]);

  await f.controller.recordVerifiedCompletion([
    opening,
    redirect,
  ]);

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening, redirect],
  );

  assert.equal(
    f.controller.getSnapshot().unassignedCount,
    2,
  );

  assert.deepEqual(
    f.store.getUnassigned().pending,
    [],
  );
});

test("TC-081 initialization restores persisted unassigned completion count", async () => {
  const f = fixture();

  f.store.recordUnassigned([
    opening,
    redirect,
  ]);

  await f.controller.initialize();

  assert.equal(
    f.controller.getSnapshot().unassignedCount,
    2,
  );

  assert.deepEqual(
    f.controller.getSnapshot().completed,
    [],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );
});

test("TC-082 uncertain daily completion preserves both identifiers together", async () => {
  const f = fixture({
    identity: unknownIdentity(),
  });

  await f.controller.initialize();

  const ids = [
    "puzzle:safe-destination",
    "daily:2026-11-30",
  ];

  const result =
    await f.controller.recordVerifiedCompletion(ids);

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [...ids].sort(),
  );

  assert.deepEqual(
    f.store.getUnassigned().pending,
    [],
  );

  assert.equal(
    f.controller.getSnapshot().unassignedCount,
    2,
  );
});

test("TC-083 failed unassigned storage write is reported explicitly", async () => {
  const f = fixture({
    identity: unknownIdentity(),

    storage: {
      getItem() {
        return null;
      },

      setItem() {
        throw new Error("Storage quota exceeded");
      },
    },
  });

  await f.controller.initialize();

  const result =
    await f.controller.recordVerifiedCompletion([
      opening,
    ]);

  assert.deepEqual(result, {
    ok: false,
    reason: "storage-error",
  });

  assert.equal(
    f.controller.getSnapshot().status,
    "storage-error",
  );

  assert.equal(
    f.controller.getSnapshot().unassignedCount,
    0,
  );

  assert.deepEqual(f.calls, []);
});

test("TC-084 failed verified account storage write is not reported as success", async () => {
  const map = new Map();

  const storage = {
    getItem(key) {
      return map.get(key) ?? null;
    },

    setItem(key, value) {
      if (key === accountStorageKey(accountA)) {
        throw new Error("Account storage write failed");
      }

      map.set(key, value);
    },
  };

  const f = fixture({ storage });

  await f.controller.initialize();

  const result =
    await f.controller.recordVerifiedCompletion([
      opening,
    ]);

  assert.deepEqual(result, {
    ok: false,
    reason: "storage-error",
  });

  assert.equal(
    f.controller.getSnapshot().status,
    "storage-error",
  );

  assert.equal(
    f.controller.isCompleted(opening),
    false,
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [],
  );

  assert.deepEqual(f.calls, []);
});

test("TC-085 concurrent verified completions preserve both pending records", async () => {
  const f = fixture();

  await f.controller.initialize();

  const results = await Promise.all([
    f.controller.recordVerifiedCompletion([
      opening,
    ]),

    f.controller.recordVerifiedCompletion([
      redirect,
    ]),
  ]);

  for (const result of results) {
    assert.deepEqual(result, {
      ok: true,
      destination: "account",
      pending: true,
    });
  }

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [opening, redirect],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening, redirect],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [],
  );
});

test("TC-086 unassigned completions are not automatically uploaded after identity recovery", async () => {
  let identity = unknownIdentity();

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  await f.controller.initialize();

  await f.controller.recordVerifiedCompletion([
    opening,
  ]);

  identity = accountIdentity(accountA);

  await f.controller.refreshIdentity();

  await f.controller.recordVerifiedCompletion([
    redirect,
  ]);

  await f.controller.synchronize();

  const posts = f.calls.filter(
    (call) => call.method === "POST",
  );

  assert.equal(posts.length, 1);
  assert.equal(posts[0].id, redirect);

  assert.deepEqual(
    posts[0].account,
    accountA,
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [redirect],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );

  assert.deepEqual(
    f.store.getUnassigned().pending,
    [],
  );
});

// ============================================================
// Dynamic synchronization queue — TC-087 to TC-102
// ============================================================

function queuePosts(f) {
  return f.calls.filter(
    (call) => call.method === "POST",
  );
}

function queueGets(f) {
  return f.calls.filter(
    (call) => call.method === "GET",
  );
}

function queueIds(count) {
  return Array.from(
    { length: count },
    (_, index) =>
      `lesson:queue-${String(index).padStart(3, "0")}`,
  );
}

// ============================================================
// Dynamic queue processing
// ============================================================

test("TC-087 completion added during GET is processed in the same pass", {
  timeout: 3000,
}, async () => {
  const wait = deferred();
  const started = deferred();

  const f = fixture({
    async load() {
      started.resolve();
      return wait.promise;
    },
  });

  await f.controller.initialize();

  const synchronization =
    f.controller.synchronize();

  await started.promise;

  const recorded =
    await f.controller.recordVerifiedCompletion([
      opening,
    ]);

  wait.resolve(success());

  await synchronization;

  assert.equal(recorded.ok, true);

  assert.deepEqual(
    queuePosts(f).map((call) => call.id),
    [opening],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [],
  );

  assert.equal(
    f.controller.getSnapshot().status,
    "ready",
  );
});

test("TC-088 completion added during POST is processed in the same pass", {
  timeout: 3000,
}, async () => {
  const wait = deferred();
  const started = deferred();

  const f = fixture({
    async record(account, id) {
      if (id === opening) {
        started.resolve();
        return wait.promise;
      }

      return success([id]);
    },
  });

  await f.controller.initialize();

  f.controller.recordCompletion([opening]);

  const synchronization =
    f.controller.synchronize();

  await started.promise;

  const recorded =
    await f.controller.recordVerifiedCompletion([
      redirect,
    ]);

  wait.resolve(success([opening]));

  await synchronization;

  assert.equal(recorded.ok, true);

  assert.deepEqual(
    queuePosts(f).map((call) => call.id),
    [opening, redirect],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [opening, redirect],
  );
});

test("TC-089 multiple new completions are included in the dynamic queue", {
  timeout: 3000,
}, async () => {
  const wait = deferred();
  const started = deferred();

  const f = fixture({
    async record(account, id) {
      if (id === opening) {
        started.resolve();
        return wait.promise;
      }

      return success([id]);
    },
  });

  await f.controller.initialize();

  f.controller.recordCompletion([opening]);

  const synchronization =
    f.controller.synchronize();

  await started.promise;

  f.controller.recordCompletion([
    redirect,
    claim,
  ]);

  wait.resolve(success([opening]));

  await synchronization;

  assert.deepEqual(
    queuePosts(f).map((call) => call.id),
    [opening, claim, redirect],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [claim, opening, redirect],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [],
  );
});

test("TC-090 server acknowledgment of multiple records prevents redundant POST requests", async () => {
  const f = fixture({
    async record() {
      return success([
        claim,
        opening,
        redirect,
      ]);
    },
  });

  await f.controller.initialize();

  f.controller.recordCompletion([
    opening,
    redirect,
    claim,
  ]);

  await f.controller.synchronize();

  assert.equal(queuePosts(f).length, 1);

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [claim, opening, redirect],
  );
});

test("TC-091 successful response without specific acknowledgment stops submission", async () => {
  const f = fixture({
    async record() {
      return success([]);
    },
  });

  await f.controller.initialize();

  f.controller.recordCompletion([
    opening,
    redirect,
  ]);

  await f.controller.synchronize();

  assert.equal(queuePosts(f).length, 1);

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening, redirect],
  );

  const snapshot =
    f.controller.getSnapshot();

  assert.equal(snapshot.status, "sync-error");

  assert.equal(
    snapshot.failure,
    "not-acknowledged",
  );
});

// ============================================================
// Bounded synchronization passes
// ============================================================

test("TC-092 synchronization enforces the maximum submission limit", async () => {
  assert.equal(
    MAX_TRAINING_SYNC_SUBMISSIONS,
    25,
  );

  const f = fixture();

  const ids = queueIds(
    MAX_TRAINING_SYNC_SUBMISSIONS + 5,
  );

  await f.controller.initialize();

  f.controller.recordCompletion(ids);

  await f.controller.synchronize();

  assert.equal(
    queuePosts(f).length,
    MAX_TRAINING_SYNC_SUBMISSIONS,
  );

  assert.equal(queueGets(f).length, 1);

  assert.equal(
    f.controller.getSnapshot().status,
    "pending",
  );
});

test("TC-093 records remaining after the submission limit are preserved", async () => {
  const f = fixture();

  const limit =
    MAX_TRAINING_SYNC_SUBMISSIONS;

  const ids = queueIds(limit + 5);

  await f.controller.initialize();

  f.controller.recordCompletion(ids);

  await f.controller.synchronize();

  const saved =
    f.store.getAccount(accountA);

  assert.deepEqual(
    saved.completed,
    ids,
  );

  assert.deepEqual(
    saved.pending,
    ids.slice(limit),
  );

  assert.deepEqual(
    f.controller.getSnapshot().pending,
    ids.slice(limit),
  );

  assert.equal(
    f.controller.getSnapshot().failure,
    null,
  );
});

test("TC-094 a subsequent synchronization pass drains remaining pending records", async () => {
  const remote = new Set();

  const f = fixture({
    async load() {
      return success([...remote]);
    },

    async record(account, id) {
      remote.add(id);

      return success([...remote]);
    },
  });

  const ids = queueIds(
    MAX_TRAINING_SYNC_SUBMISSIONS + 5,
  );

  await f.controller.initialize();

  f.controller.recordCompletion(ids);

  await f.controller.synchronize();

  assert.equal(
    f.controller.getSnapshot().status,
    "pending",
  );

  await f.controller.synchronize();

  assert.equal(queueGets(f).length, 2);
  assert.equal(queuePosts(f).length, ids.length);

  assert.equal(remote.size, ids.length);

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    ids,
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [],
  );

  assert.equal(
    f.controller.getSnapshot().status,
    "ready",
  );
});

// ============================================================
// Account-transition synchronization
// ============================================================

test("TC-095 Account B synchronization waits for Account A and then executes", {
  timeout: 3000,
}, async () => {
  let identity = accountIdentity(accountA);

  const wait = deferred();
  const started = deferred();

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },

    async load(account) {
      if (account.userId === accountA.userId) {
        started.resolve();
        return wait.promise;
      }

      return success();
    },
  });

  f.store.recordAccount(accountA, [opening]);
  f.store.recordAccount(accountB, [redirect]);

  await f.controller.initialize();

  const first = f.controller.synchronize();

  await started.promise;

  identity = accountIdentity(accountB);

  await f.controller.refreshIdentity();

  const second = f.controller.synchronize();

  assert.notEqual(first, second);

  await Promise.resolve();

  assert.equal(queueGets(f).length, 1);

  wait.resolve(success([opening]));

  await Promise.all([first, second]);

  assert.deepEqual(
    queueGets(f).map((call) => call.account),
    [accountA, accountB],
  );

  assert.deepEqual(
    queuePosts(f),
    [{
      method: "POST",
      account: accountB,
      id: redirect,
    }],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening],
  );

  assert.deepEqual(
    f.store.getAccount(accountB).pending,
    [],
  );

  assert.equal(
    f.controller.getSnapshot().status,
    "ready",
  );
});

test("TC-096 overlapping requests for the newly selected account are deduplicated", {
  timeout: 3000,
}, async () => {
  let identity = accountIdentity(accountA);

  const wait = deferred();
  const started = deferred();

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },

    async load(account) {
      if (account.userId === accountA.userId) {
        started.resolve();
        return wait.promise;
      }

      return success();
    },
  });

  f.store.recordAccount(accountB, [redirect]);

  await f.controller.initialize();

  const first = f.controller.synchronize();

  await started.promise;

  identity = accountIdentity(accountB);

  await f.controller.refreshIdentity();

  const second = f.controller.synchronize();
  const third = f.controller.synchronize();

  assert.equal(second, third);
  assert.notEqual(first, second);

  wait.resolve(success());

  await Promise.all([
    first,
    second,
    third,
  ]);

  assert.equal(queueGets(f).length, 2);
  assert.equal(queuePosts(f).length, 1);

  assert.deepEqual(
    queuePosts(f)[0].account,
    accountB,
  );

  assert.deepEqual(
    f.store.getAccount(accountB).pending,
    [],
  );
});

test("TC-097 outdated queued identity generation is skipped", {
  timeout: 3000,
}, async () => {
  let identity = accountIdentity(accountA);

  const wait = deferred();
  const started = deferred();

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },

    async load(account) {
      if (
        account.provider === "local" &&
        account.userId === accountA.userId
      ) {
        started.resolve();
        return wait.promise;
      }

      return success();
    },
  });

  f.store.recordAccount(accountA, [opening]);
  f.store.recordAccount(accountB, [redirect]);
  f.store.recordAccount(sitesAccount, [claim]);

  await f.controller.initialize();

  const first = f.controller.synchronize();

  await started.promise;

  identity = accountIdentity(accountB);

  await f.controller.refreshIdentity();

  const second = f.controller.synchronize();

  // Change identity again before Account B
  // has an opportunity to synchronize.
  identity = accountIdentity(sitesAccount);

  await f.controller.refreshIdentity();

  const third = f.controller.synchronize();

  wait.resolve(success());

  await Promise.all([
    first,
    second,
    third,
  ]);

  assert.deepEqual(
    queueGets(f).map((call) => call.account),
    [accountA, sitesAccount],
  );

  assert.deepEqual(
    queuePosts(f).map((call) => call.account),
    [sitesAccount],
  );

  assert.deepEqual(
    f.store.getAccount(accountB).pending,
    [redirect],
  );

  assert.deepEqual(
    f.store.getAccount(sitesAccount).pending,
    [],
  );

  assert.deepEqual(
    f.controller.getSnapshot().identity,
    accountIdentity(sitesAccount),
  );
});

test("TC-098 cancellation while waiting prevents queued account synchronization", {
  timeout: 3000,
}, async () => {
  let identity = accountIdentity(accountA);

  const wait = deferred();
  const started = deferred();

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },

    async load() {
      started.resolve();
      return wait.promise;
    },
  });

  f.store.recordAccount(accountA, [opening]);
  f.store.recordAccount(accountB, [redirect]);

  await f.controller.initialize();

  const first = f.controller.synchronize();

  await started.promise;

  identity = accountIdentity(accountB);

  await f.controller.refreshIdentity();

  const second = f.controller.synchronize();

  const before = f.snapshots.length;

  f.abort.abort();

  wait.resolve(success([opening]));

  await Promise.all([first, second]);

  assert.equal(queueGets(f).length, 1);
  assert.equal(queuePosts(f).length, 0);

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening],
  );

  assert.deepEqual(
    f.store.getAccount(accountB).pending,
    [redirect],
  );

  assert.equal(
    f.controller.getSnapshot().status,
    "disposed",
  );

  assert.equal(f.snapshots.length, before);
});

// ============================================================
// Queue failure handling
// ============================================================

test("TC-099 network failure stops the dynamic queue and preserves unacknowledged records", {
  timeout: 3000,
}, async () => {
  const wait = deferred();
  const started = deferred();

  const f = fixture({
    async record() {
      started.resolve();
      return wait.promise;
    },
  });

  await f.controller.initialize();

  f.controller.recordCompletion([opening]);

  const synchronization =
    f.controller.synchronize();

  await started.promise;

  f.controller.recordCompletion([redirect]);

  wait.resolve(failure("network"));

  await synchronization;

  assert.equal(queuePosts(f).length, 1);

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening, redirect],
  );

  assert.equal(
    f.controller.getSnapshot().status,
    "offline",
  );
});

test("TC-100 rate limiting stops the queue and preserves remaining records", async () => {
  let submitted = 0;

  const f = fixture({
    async record(account, id) {
      submitted++;

      return submitted === 1
        ? success([id])
        : failure("rate-limited", 429);
    },
  });

  await f.controller.initialize();

  f.controller.recordCompletion([
    claim,
    opening,
    redirect,
  ]);

  await f.controller.synchronize();

  assert.equal(queuePosts(f).length, 2);

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [claim, opening, redirect],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening, redirect],
  );

  const snapshot =
    f.controller.getSnapshot();

  assert.equal(snapshot.status, "sync-error");

  assert.equal(
    snapshot.failure,
    "rate-limited",
  );
});

test("TC-101 API-reported cancellation does not leave controller syncing indefinitely", async () => {
  const f = fixture({
    async record() {
      return failure("aborted");
    },
  });

  await f.controller.initialize();

  f.controller.recordCompletion([opening]);

  await f.controller.synchronize();

  assert.equal(f.abort.signal.aborted, false);

  const snapshot =
    f.controller.getSnapshot();

  assert.equal(snapshot.status, "sync-error");
  assert.equal(snapshot.failure, "aborted");

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening],
  );

  assert.equal(queuePosts(f).length, 1);
});

// ============================================================
// Synchronization notification lifecycle
// ============================================================

test("TC-102 final pending notification can request a subsequent synchronization pass", {
  timeout: 3000,
}, async () => {
  let nextSynchronization = null;

  const remote = new Set();

  const f = fixture({
    async load() {
      return success([...remote]);
    },

    async record(account, id) {
      remote.add(id);
      return success([...remote]);
    },

    onChange(snapshot) {
      if (
        snapshot.status === "pending" &&
        nextSynchronization === null
      ) {
        nextSynchronization =
          f.controller.synchronize();
      }
    },
  });

  const ids = queueIds(
    MAX_TRAINING_SYNC_SUBMISSIONS + 5,
  );

  await f.controller.initialize();

  f.controller.recordCompletion(ids);

  const first = f.controller.synchronize();

  await first;

  assert.ok(nextSynchronization);

  assert.notEqual(
    first,
    nextSynchronization,
  );

  await nextSynchronization;

  assert.equal(queueGets(f).length, 2);

  assert.equal(
    queuePosts(f).length,
    ids.length,
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    ids,
  );

  assert.equal(
    f.controller.getSnapshot().status,
    "ready",
  );
});

// ============================================================
// Training attempt identity binding — TC-103 to TC-114
// ============================================================

test("TC-103 captures a confirmed guest training attempt", async () => {
  const f = fixture({
    identity: guest,
  });

  await f.controller.initialize();

  const attempt =
    f.controller.beginAttempt();

  assert.deepEqual(
    attempt.identity,
    guest,
  );

  assert.ok(
    Number.isInteger(attempt.generation),
  );

  assert.ok(attempt.generation > 0);

  const result =
    await f.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  assert.deepEqual(result, {
    ok: true,
    destination: "guest",
    pending: false,
  });

  assert.deepEqual(
    f.store.getGuest().completed,
    [opening],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [],
  );

  assert.deepEqual(f.calls, []);
});

test("TC-104 captures a confirmed authenticated training attempt", async () => {
  const f = fixture();

  await f.controller.initialize();

  const attempt =
    f.controller.beginAttempt();

  assert.deepEqual(
    attempt.identity,
    accountIdentity(accountA),
  );

  assert.ok(
    Number.isInteger(attempt.generation),
  );

  assert.ok(attempt.generation > 0);

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );

  assert.deepEqual(f.calls, []);
});

test("TC-105 unchanged attempt identity permits verified account completion", async () => {
  let identityCalls = 0;

  const f = fixture({
    async resolveIdentity() {
      identityCalls++;

      return accountIdentity(accountA);
    },
  });

  await f.controller.initialize();

  const attempt =
    f.controller.beginAttempt();

  const result =
    await f.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  assert.deepEqual(result, {
    ok: true,
    destination: "account",
    pending: true,
  });

  assert.equal(identityCalls, 2);

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [opening],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [],
  );
});

test("TC-106 Account A attempt cannot be attributed to Account B after refresh", async () => {
  let identity = accountIdentity(accountA);

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  f.store.recordAccount(
    accountA,
    [redirect],
  );

  f.store.recordAccount(
    accountB,
    [claim],
  );

  await f.controller.initialize();

  const attempt =
    f.controller.beginAttempt();

  identity = accountIdentity(accountB);

  await f.controller.refreshIdentity();

  const result =
    await f.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [redirect],
  );

  assert.deepEqual(
    f.store.getAccount(accountB).completed,
    [claim],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );

  assert.deepEqual(
    f.controller.getSnapshot().identity,
    accountIdentity(accountB),
  );

  assert.deepEqual(
    f.controller.getSnapshot().completed,
    [claim],
  );
});

test("TC-107 guest attempt cannot be automatically credited after sign-in", async () => {
  let identity = guest;

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  await f.controller.initialize();

  const attempt =
    f.controller.beginAttempt();

  identity = accountIdentity(accountA);

  await f.controller.refreshIdentity();

  const result =
    await f.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  assert.deepEqual(
    f.store.getGuest().completed,
    [],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );

  assert.deepEqual(f.calls, []);
});

test("TC-108 authenticated attempt cannot be assigned to guest after sign-out", async () => {
  let identity = accountIdentity(accountA);

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  await f.controller.initialize();

  const attempt =
    f.controller.beginAttempt();

  identity = guest;

  await f.controller.refreshIdentity();

  const result =
    await f.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );

  assert.deepEqual(
    f.store.getGuest().completed,
    [],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );
});

test("TC-109 attempt started with unknown identity remains unassigned after recovery", async () => {
  let identity = unknownIdentity();

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  await f.controller.initialize();

  const attempt =
    f.controller.beginAttempt();

  assert.equal(
    attempt.identity.kind,
    "unknown",
  );

  identity = accountIdentity(accountA);

  await f.controller.refreshIdentity();

  const result =
    await f.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );

  assert.equal(
    f.controller.getSnapshot().unassignedCount,
    1,
  );
});

test("TC-110 attempt ownership includes the authentication provider", async () => {
  let identity = accountIdentity(accountA);

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  await f.controller.initialize();

  const attempt =
    f.controller.beginAttempt();

  // Both accounts have the same user ID,
  // but their authentication providers differ.
  assert.equal(
    accountA.userId,
    sitesAccount.userId,
  );

  identity = accountIdentity(sitesAccount);

  await f.controller.refreshIdentity();

  const result =
    await f.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );

  assert.deepEqual(
    f.store.getAccount(sitesAccount).completed,
    [],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );
});

test("TC-111 returning to Account A does not restore an invalidated attempt", async () => {
  let identity = accountIdentity(accountA);

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  await f.controller.initialize();

  const attempt =
    f.controller.beginAttempt();

  identity = accountIdentity(accountB);

  await f.controller.refreshIdentity();

  identity = accountIdentity(accountA);

  await f.controller.refreshIdentity();

  const currentAttempt =
    f.controller.beginAttempt();

  assert.deepEqual(
    attempt.identity,
    currentAttempt.identity,
  );

  assert.ok(
    currentAttempt.generation >
      attempt.generation,
  );

  const result =
    await f.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );

  assert.deepEqual(
    f.store.getAccount(accountB).completed,
    [],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );
});

test("TC-112 attempt issued by another controller cannot authorize account attribution", async () => {
  const first = fixture();
  const second = fixture();

  await first.controller.initialize();
  await second.controller.initialize();

  const attempt =
    first.controller.beginAttempt();

  const secondAttempt =
    second.controller.beginAttempt();

  // Identity and generation can match,
  // but the issuing controllers differ.
  assert.deepEqual(
    attempt,
    secondAttempt,
  );

  const result =
    await second.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  assert.deepEqual(
    second.store.getAccount(accountA).completed,
    [],
  );

  assert.deepEqual(
    second.store.getUnassigned().completed,
    [opening],
  );

  assert.deepEqual(
    first.store.getUnassigned().completed,
    [],
  );
});

test("TC-113 modifying a returned attempt context cannot transfer ownership", async () => {
  let identity = accountIdentity(accountA);

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  await f.controller.initialize();

  const original =
    f.controller.beginAttempt();

  identity = accountIdentity(accountB);

  await f.controller.refreshIdentity();

  const current =
    f.controller.beginAttempt();

  // Attempt to modify the externally returned
  // context so that it matches Account B.
  original.generation = current.generation;
  original.identity.account.userId =
    accountB.userId;

  assert.deepEqual(
    original,
    current,
  );

  const result =
    await f.controller.recordVerifiedCompletion(
      [opening],
      original,
    );

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );

  assert.deepEqual(
    f.store.getAccount(accountB).completed,
    [],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );
});

test("TC-114 new attempt after identity recovery permits verified completion", async () => {
  let identity = unknownIdentity();

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  await f.controller.initialize();

  const oldAttempt =
    f.controller.beginAttempt();

  identity = accountIdentity(accountA);

  await f.controller.refreshIdentity();

  const newAttempt =
    f.controller.beginAttempt();

  const oldResult =
    await f.controller.recordVerifiedCompletion(
      [opening],
      oldAttempt,
    );

  const newResult =
    await f.controller.recordVerifiedCompletion(
      [redirect],
      newAttempt,
    );

  assert.deepEqual(oldResult, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  assert.deepEqual(newResult, {
    ok: true,
    destination: "account",
    pending: true,
  });

  await f.controller.synchronize();

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [redirect],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );

  const posts = f.calls.filter(
    (call) => call.method === "POST",
  );

  assert.equal(posts.length, 1);
  assert.equal(posts[0].id, redirect);

  assert.deepEqual(
    posts[0].account,
    accountA,
  );

  assert.equal(
    f.controller.getSnapshot().status,
    "ready",
  );
});

// ============================================================
// Completion durability — TC-115 to TC-124
// ============================================================

test("TC-115 recovery journal is persisted before fresh identity verification", {
  timeout: 3000,
}, async () => {
  let identityCalls = 0;

  const wait = deferred();
  const started = deferred();

  const f = fixture({
    async resolveIdentity() {
      identityCalls++;

      if (identityCalls === 1) {
        return accountIdentity(accountA);
      }

      started.resolve();

      return wait.promise;
    },
  });

  await f.controller.initialize();

  const attempt = f.controller.beginAttempt();

  const recording =
    f.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  // The journal must already exist even
  // before the recording promise resolves.
  const entries =
    f.controller.getRecoveryEntries();

  assert.equal(entries.length, 1);

  assert.deepEqual(
    entries[0].items,
    [opening],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );

  await started.promise;

  assert.deepEqual(
    f.controller.getRecoveryEntries(),
    entries,
  );

  wait.resolve(accountIdentity(accountA));

  const result = await recording;

  assert.deepEqual(result, {
    ok: true,
    destination: "account",
    pending: true,
  });

  assert.deepEqual(
    f.controller.getRecoveryEntries(),
    [],
  );
});

test("TC-116 successful account completion clears its journal entry", async () => {
  const f = fixture();

  await f.controller.initialize();

  const attempt = f.controller.beginAttempt();

  const result =
    await f.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  assert.deepEqual(result, {
    ok: true,
    destination: "account",
    pending: true,
  });

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [opening],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening],
  );

  assert.deepEqual(
    f.controller.getRecoveryEntries(),
    [],
  );

  assert.deepEqual(f.calls, []);
});

test("TC-117 successful guest completion clears its journal entry", async () => {
  const f = fixture({
    identity: guest,
  });

  await f.controller.initialize();

  const attempt = f.controller.beginAttempt();

  const result =
    await f.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  assert.deepEqual(result, {
    ok: true,
    destination: "guest",
    pending: false,
  });

  assert.deepEqual(
    f.store.getGuest().completed,
    [opening],
  );

  assert.deepEqual(
    f.controller.getRecoveryEntries(),
    [],
  );

  assert.deepEqual(f.calls, []);
});

test("TC-118 successful unassigned recording clears journal without assigning ownership", async () => {
  const f = fixture({
    identity: unknownIdentity(),
  });

  await f.controller.initialize();

  const attempt = f.controller.beginAttempt();

  const result =
    await f.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );

  assert.deepEqual(
    f.store.getGuest().completed,
    [],
  );

  assert.deepEqual(
    f.controller.getRecoveryEntries(),
    [],
  );

  assert.deepEqual(f.calls, []);
});

test("TC-119 interrupted verification leaves a journal entry recoverable by another controller", {
  timeout: 3000,
}, async () => {
  let identityCalls = 0;

  const wait = deferred();
  const started = deferred();

  const first = fixture({
    async resolveIdentity() {
      identityCalls++;

      if (identityCalls === 1) {
        return accountIdentity(accountA);
      }

      started.resolve();

      return wait.promise;
    },
  });

  await first.controller.initialize();

  const attempt =
    first.controller.beginAttempt();

  const recording =
    first.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  await started.promise;

  const persisted =
    first.controller.getRecoveryEntries();

  assert.equal(persisted.length, 1);

  first.abort.abort();

  // Simulate reopening the application using
  // the same persistent storage.
  const second = fixture({
    storage: first.storage,
    identity: accountIdentity(accountB),
  });

  await second.controller.initialize();

  assert.deepEqual(
    second.controller.getRecoveryEntries(),
    persisted,
  );

  assert.deepEqual(
    second.store.getAccount(accountB).completed,
    [],
  );

  await second.controller.synchronize();

  assert.equal(queuePosts(second).length, 0);

  // Allow the original operation to settle.
  wait.resolve(unknownIdentity("aborted"));

  const result = await recording;

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  assert.deepEqual(
    second.store.getUnassigned().completed,
    [opening],
  );

  assert.deepEqual(
    second.controller.getRecoveryEntries(),
    [],
  );
});

test("TC-120 failed destination write retains the staged recovery entry", async () => {
  const map = new Map();

  const storage = {
    getItem(key) {
      return map.get(key) ?? null;
    },

    setItem(key, value) {
      if (key === accountStorageKey(accountA)) {
        throw new Error(
          "Destination write failed",
        );
      }

      map.set(key, value);
    },
  };

  const f = fixture({ storage });

  await f.controller.initialize();

  const attempt = f.controller.beginAttempt();

  const result =
    await f.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  assert.deepEqual(result, {
    ok: false,
    reason: "storage-error",
  });

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );

  const entries =
    f.controller.getRecoveryEntries();

  assert.equal(entries.length, 1);

  assert.deepEqual(
    entries[0].items,
    [opening],
  );

  assert.equal(
    f.controller.getSnapshot().status,
    "storage-error",
  );

  assert.deepEqual(f.calls, []);
});

test("TC-121 journal cleanup failure reports successfully saved completion accurately", async () => {
  const map = new Map();

  let journalWrites = 0;

  const storage = {
    getItem(key) {
      return map.get(key) ?? null;
    },

    setItem(key, value) {
      if (key === TRAINING_JOURNAL_KEY) {
        journalWrites++;

        // Allow initial staging but reject cleanup.
        if (journalWrites === 2) {
          throw new Error(
            "Journal cleanup failed",
          );
        }
      }

      map.set(key, value);
    },
  };

  const f = fixture({ storage });

  await f.controller.initialize();

  const attempt = f.controller.beginAttempt();

  const result =
    await f.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  assert.deepEqual(result, {
    ok: true,
    destination: "account",
    pending: true,
    recoveryPending: true,
  });

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [opening],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening],
  );

  const entries =
    f.controller.getRecoveryEntries();

  assert.equal(entries.length, 1);

  assert.deepEqual(
    entries[0].items,
    [opening],
  );

  assert.equal(
    f.controller.getSnapshot().status,
    "storage-error",
  );

  assert.deepEqual(f.calls, []);
});

test("TC-122 initial journal failure prevents identity verification and destination writes", async () => {
  const map = new Map();

  let identityCalls = 0;

  const storage = {
    getItem(key) {
      return map.get(key) ?? null;
    },

    setItem(key, value) {
      if (key === TRAINING_JOURNAL_KEY) {
        throw new Error(
          "Journal staging failed",
        );
      }

      map.set(key, value);
    },
  };

  const f = fixture({
    storage,

    async resolveIdentity() {
      identityCalls++;

      return accountIdentity(accountA);
    },
  });

  await f.controller.initialize();

  const attempt = f.controller.beginAttempt();

  const result =
    await f.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  assert.deepEqual(result, {
    ok: false,
    reason: "storage-error",
  });

  // Only the initialization identity request
  // should have occurred.
  assert.equal(identityCalls, 1);

  assert.deepEqual(
    f.controller.getRecoveryEntries(),
    [],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [],
  );

  assert.deepEqual(f.calls, []);
});

test("TC-123 concurrent completion operations retain independent journal entries", {
  timeout: 3000,
}, async () => {
  let identityCalls = 0;

  const firstWait = deferred();
  const secondWait = deferred();

  const f = fixture({
    async resolveIdentity() {
      identityCalls++;

      if (identityCalls === 1) {
        return accountIdentity(accountA);
      }

      return identityCalls === 2
        ? firstWait.promise
        : secondWait.promise;
    },
  });

  await f.controller.initialize();

  const firstAttempt =
    f.controller.beginAttempt();

  const secondAttempt =
    f.controller.beginAttempt();

  const first =
    f.controller.recordVerifiedCompletion(
      [opening],
      firstAttempt,
    );

  const second =
    f.controller.recordVerifiedCompletion(
      [redirect],
      secondAttempt,
    );

  const entries =
    f.controller.getRecoveryEntries();

  assert.equal(entries.length, 2);

  assert.notEqual(
    entries[0].id,
    entries[1].id,
  );

  // Complete the second operation first.
  secondWait.resolve(
    accountIdentity(accountA),
  );

  const secondResult = await second;

  assert.equal(secondResult.ok, true);

  assert.deepEqual(
    f.controller.getRecoveryEntries(),
    [entries[0]],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [redirect],
  );

  firstWait.resolve(
    accountIdentity(accountA),
  );

  const firstResult = await first;

  assert.equal(firstResult.ok, true);

  assert.deepEqual(
    f.controller.getRecoveryEntries(),
    [],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [opening, redirect],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening, redirect],
  );
});

test("TC-124 unresolved recovery records are never automatically attributed or uploaded", async () => {
  const f = fixture();

  const journal =
    new TrainingCompletionJournal(
      f.storage,
    );

  const unresolved = journal.stage([
    opening,
    "daily:2026-11-30",
    "puzzle:safe-destination",
  ]);

  await f.controller.initialize();

  assert.deepEqual(
    f.controller.getRecoveryEntries(),
    [unresolved],
  );

  assert.deepEqual(
    f.controller.getSnapshot().completed,
    [],
  );

  const attempt = f.controller.beginAttempt();

  const result =
    await f.controller.recordVerifiedCompletion(
      [redirect],
      attempt,
    );

  assert.equal(result.ok, true);

  await f.controller.synchronize();

  const posts = queuePosts(f);

  assert.equal(posts.length, 1);
  assert.equal(posts[0].id, redirect);

  assert.deepEqual(
    posts[0].account,
    accountA,
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [redirect],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [],
  );

  assert.deepEqual(
    f.controller.getRecoveryEntries(),
    [unresolved],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [],
  );
});

// ============================================================
// Explicit journal recovery — TC-125 to TC-138
// ============================================================

test("TC-125 retrieves inactive recoverable journal entries", async () => {
  const f = fixture();

  const journal =
    new TrainingCompletionJournal(f.storage);

  const first = journal.stage([opening]);
  const second = journal.stage([redirect]);

  await f.controller.initialize();

  assert.deepEqual(
    f.controller.getRecoverableEntries(),
    [first, second],
  );

  assert.deepEqual(
    f.controller.getRecoveryEntries(),
    [first, second],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [],
  );

  assert.deepEqual(f.calls, []);
});

test("TC-126 active journal entries are excluded from recoverable entries", {
  timeout: 3000,
}, async () => {
  let identityCalls = 0;

  const wait = deferred();

  const f = fixture({
    async resolveIdentity() {
      identityCalls++;

      if (identityCalls === 1) {
        return accountIdentity(accountA);
      }

      return wait.promise;
    },
  });

  const journal =
    new TrainingCompletionJournal(f.storage);

  const inactive = journal.stage([redirect]);

  await f.controller.initialize();

  const attempt =
    f.controller.beginAttempt();

  const recording =
    f.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  try {
    assert.equal(
      f.controller.getRecoveryEntries().length,
      2,
    );

    assert.deepEqual(
      f.controller.getRecoverableEntries(),
      [inactive],
    );

  } finally {
    wait.resolve(accountIdentity(accountA));
    await recording;
  }

  assert.deepEqual(
    f.controller.getRecoverableEntries(),
    [inactive],
  );
});

test("TC-127 explicit recovery rejects an actively processed journal entry", {
  timeout: 3000,
}, async () => {
  let identityCalls = 0;

  const wait = deferred();

  const f = fixture({
    async resolveIdentity() {
      identityCalls++;

      if (identityCalls === 1) {
        return accountIdentity(accountA);
      }

      return wait.promise;
    },
  });

  await f.controller.initialize();

  const recording =
    f.controller.recordVerifiedCompletion(
      [opening],
      f.controller.beginAttempt(),
    );

  try {
    const entries =
      f.controller.getRecoveryEntries();

    assert.equal(entries.length, 1);

    const result =
      f.controller.recoverCompletion(
        entries[0].id,
      );

    assert.deepEqual(result, {
      ok: false,
      reason: "busy",
    });

    assert.deepEqual(
      f.controller.getRecoveryEntries(),
      entries,
    );

    assert.deepEqual(
      f.store.getUnassigned().completed,
      [],
    );

  } finally {
    wait.resolve(accountIdentity(accountA));
    await recording;
  }

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [opening],
  );

  assert.deepEqual(
    f.controller.getRecoveryEntries(),
    [],
  );
});

test("TC-128 active journal entries are protected across controller instances", {
  timeout: 3000,
}, async () => {
  let identityCalls = 0;

  const wait = deferred();

  const first = fixture({
    async resolveIdentity() {
      identityCalls++;

      if (identityCalls === 1) {
        return accountIdentity(accountA);
      }

      return wait.promise;
    },
  });

  await first.controller.initialize();

  const recording =
    first.controller.recordVerifiedCompletion(
      [opening],
      first.controller.beginAttempt(),
    );

  try {
    const entries =
      first.controller.getRecoveryEntries();

    assert.equal(entries.length, 1);

    first.abort.abort();

    const second = fixture({
      storage: first.storage,
      identity: accountIdentity(accountB),
    });

    await second.controller.initialize();

    assert.deepEqual(
      second.controller.getRecoveryEntries(),
      entries,
    );

    assert.deepEqual(
      second.controller.getRecoverableEntries(),
      [],
    );

    assert.deepEqual(
      second.controller.recoverCompletion(
        entries[0].id,
      ),
      {
        ok: false,
        reason: "busy",
      },
    );

    assert.deepEqual(
      second.store.getAccount(accountB).completed,
      [],
    );

    assert.deepEqual(
      second.store.getUnassigned().completed,
      [],
    );

    assert.deepEqual(second.calls, []);

  } finally {
    first.abort.abort();

    wait.resolve(
      unknownIdentity("aborted"),
    );

    await recording;
  }

  assert.deepEqual(
    first.store.getUnassigned().completed,
    [opening],
  );
});

test("TC-129 explicitly recovers selected entry into unassigned storage", async () => {
  const f = fixture();

  const journal =
    new TrainingCompletionJournal(f.storage);

  const entry = journal.stage([opening]);

  await f.controller.initialize();

  const result =
    f.controller.recoverCompletion(entry.id);

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
    recovered: [opening],
  });

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );

  assert.deepEqual(
    f.store.getUnassigned().pending,
    [],
  );

  assert.deepEqual(
    f.controller.getRecoveryEntries(),
    [],
  );

  assert.equal(
    f.controller.getSnapshot().unassignedCount,
    1,
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );

  assert.deepEqual(
    f.store.getGuest().completed,
    [],
  );

  assert.deepEqual(f.calls, []);
});

test("TC-130 recovering one journal entry preserves unrelated entries", async () => {
  const f = fixture();

  const journal =
    new TrainingCompletionJournal(f.storage);

  const first = journal.stage([opening]);
  const second = journal.stage([redirect]);
  const third = journal.stage([claim]);

  await f.controller.initialize();

  const result =
    f.controller.recoverCompletion(second.id);

  assert.equal(result.ok, true);

  assert.deepEqual(
    f.controller.getRecoveryEntries(),
    [first, third],
  );

  assert.deepEqual(
    f.controller.getRecoverableEntries(),
    [first, third],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [redirect],
  );
});

test("TC-131 recovery preserves daily puzzle identifiers together", async () => {
  const f = fixture();

  const journal =
    new TrainingCompletionJournal(f.storage);

  const ids = [
    "puzzle:safe-destination",
    "daily:2026-11-30",
  ];

  const entry = journal.stage(ids);

  await f.controller.initialize();

  const result =
    f.controller.recoverCompletion(entry.id);

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
    recovered: [...ids].sort(),
  });

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [...ids].sort(),
  );

  assert.deepEqual(
    f.store.getUnassigned().pending,
    [],
  );

  assert.deepEqual(
    f.controller.getRecoveryEntries(),
    [],
  );

  assert.equal(
    f.controller.getSnapshot().unassignedCount,
    2,
  );
});

test("TC-132 recovery rejects nonexistent journal entries", async () => {
  const f = fixture();

  const journal =
    new TrainingCompletionJournal(f.storage);

  const existing = journal.stage([opening]);

  await f.controller.initialize();

  const result =
    f.controller.recoverCompletion(
      "nonexistent-entry",
    );

  assert.deepEqual(result, {
    ok: false,
    reason: "not-found",
  });

  assert.deepEqual(
    f.controller.getRecoveryEntries(),
    [existing],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [],
  );

  assert.deepEqual(f.calls, []);
});

test("TC-133 disposed controller cannot recover journal entries", async () => {
  const f = fixture();

  const journal =
    new TrainingCompletionJournal(f.storage);

  const entry = journal.stage([opening]);

  await f.controller.initialize();

  const before = f.snapshots.length;

  f.abort.abort();

  assert.deepEqual(
    f.controller.getRecoverableEntries(),
    [],
  );

  assert.deepEqual(
    f.controller.recoverCompletion(entry.id),
    {
      ok: false,
      reason: "aborted",
    },
  );

  assert.deepEqual(
    journal.getEntries(),
    [entry],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [],
  );

  assert.equal(
    f.snapshots.length,
    before,
  );
});

test("TC-134 failed recovery destination write preserves the journal entry", async () => {
  const map = new Map();

  let rejectWrite = true;

  const storage = {
    getItem(key) {
      return map.get(key) ?? null;
    },

    setItem(key, value) {
      if (
        rejectWrite &&
        key === "tactix.training.unassigned.v2"
      ) {
        throw new Error(
          "Unassigned storage write failed",
        );
      }

      map.set(key, value);
    },
  };

  const f = fixture({ storage });

  const journal =
    new TrainingCompletionJournal(storage);

  const entry = journal.stage([opening]);

  await f.controller.initialize();

  const result =
    f.controller.recoverCompletion(entry.id);

  assert.deepEqual(result, {
    ok: false,
    reason: "storage-error",
  });

  assert.deepEqual(
    journal.getEntries(),
    [entry],
  );

  assert.deepEqual(
    f.controller.getRecoverableEntries(),
    [entry],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [],
  );

  assert.equal(
    f.controller.getSnapshot().status,
    "storage-error",
  );

  // Verify that recovery can be retried.
  rejectWrite = false;

  const retried =
    f.controller.recoverCompletion(entry.id);

  assert.equal(retried.ok, true);

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );

  assert.deepEqual(
    journal.getEntries(),
    [],
  );
});

test("TC-135 cleanup failure reports saved recovery and preserves journal", async () => {
  const map = new Map();

  let rejectCleanup = false;

  const storage = {
    getItem(key) {
      return map.get(key) ?? null;
    },

    setItem(key, value) {
      if (
        rejectCleanup &&
        key === TRAINING_JOURNAL_KEY
      ) {
        throw new Error(
          "Recovery cleanup failed",
        );
      }

      map.set(key, value);
    },
  };

  const f = fixture({ storage });

  const journal =
    new TrainingCompletionJournal(storage);

  const entry = journal.stage([opening]);

  await f.controller.initialize();

  rejectCleanup = true;

  const result =
    f.controller.recoverCompletion(entry.id);

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
    recovered: [opening],
    recoveryPending: true,
  });

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );

  assert.deepEqual(
    journal.getEntries(),
    [entry],
  );

  assert.deepEqual(
    f.controller.getRecoverableEntries(),
    [entry],
  );

  assert.equal(
    f.controller.getSnapshot().status,
    "storage-error",
  );

  assert.deepEqual(f.calls, []);
});

test("TC-136 retrying recovered entries never duplicates completion identifiers", async () => {
  const map = new Map();

  let rejectCleanup = false;

  const storage = {
    getItem(key) {
      return map.get(key) ?? null;
    },

    setItem(key, value) {
      if (
        rejectCleanup &&
        key === TRAINING_JOURNAL_KEY
      ) {
        throw new Error(
          "Temporary cleanup failure",
        );
      }

      map.set(key, value);
    },
  };

  const f = fixture({ storage });

  const journal =
    new TrainingCompletionJournal(storage);

  const entry = journal.stage([
    opening,
    redirect,
  ]);

  f.store.recordUnassigned([opening]);

  await f.controller.initialize();

  rejectCleanup = true;

  const first =
    f.controller.recoverCompletion(entry.id);

  assert.equal(first.ok, true);
  assert.equal(first.recoveryPending, true);

  rejectCleanup = false;

  const second =
    f.controller.recoverCompletion(entry.id);

  assert.deepEqual(second, {
    ok: true,
    destination: "unassigned",
    pending: false,
    recovered: [opening, redirect],
  });

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening, redirect],
  );

  assert.deepEqual(
    f.store.getUnassigned().pending,
    [],
  );

  assert.deepEqual(
    journal.getEntries(),
    [],
  );

  assert.equal(
    f.controller.getSnapshot().unassignedCount,
    2,
  );

  assert.deepEqual(
    f.controller.recoverCompletion(entry.id),
    {
      ok: false,
      reason: "not-found",
    },
  );
});

test("TC-137 malformed journal data is preserved during failed recovery", async () => {
  const f = fixture();

  await f.controller.initialize();

  const malformed = "{invalid-journal-json";

  f.storage.setItem(
    TRAINING_JOURNAL_KEY,
    malformed,
  );

  assert.throws(() =>
    f.controller.getRecoverableEntries(),
  );

  assert.deepEqual(
    f.controller.recoverCompletion("entry-a"),
    {
      ok: false,
      reason: "storage-error",
    },
  );

  assert.equal(
    f.storage.getItem(TRAINING_JOURNAL_KEY),
    malformed,
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [],
  );

  assert.equal(
    f.controller.getSnapshot().status,
    "storage-error",
  );

  assert.deepEqual(f.calls, []);
});

test("TC-138 explicitly recovered progress is never automatically uploaded", async () => {
  const f = fixture();

  const journal =
    new TrainingCompletionJournal(f.storage);

  const entry = journal.stage([opening]);

  await f.controller.initialize();

  const recovered =
    f.controller.recoverCompletion(entry.id);

  assert.equal(recovered.ok, true);

  assert.deepEqual(f.calls, []);

  const recorded =
    await f.controller.recordVerifiedCompletion(
      [redirect],
      f.controller.beginAttempt(),
    );

  assert.equal(recorded.ok, true);

  await f.controller.synchronize();

  const posts = queuePosts(f);

  assert.equal(posts.length, 1);

  assert.equal(posts[0].id, redirect);

  assert.deepEqual(
    posts[0].account,
    accountA,
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [redirect],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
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
    f.controller.getRecoveryEntries(),
    [],
  );
});

// ============================================================
// Identity revalidation — TC-139 to TC-158
// ============================================================

test("TC-139 same-account revalidation preserves identity generation", async () => {
  let identityCalls = 0;

  const f = fixture({
    async resolveIdentity() {
      identityCalls++;
      return accountIdentity(accountA);
    },
  });

  await f.controller.initialize();

  const before = f.controller.beginAttempt();

  await f.controller.revalidateIdentity();

  const after = f.controller.beginAttempt();

  assert.equal(identityCalls, 2);

  assert.equal(
    after.generation,
    before.generation,
  );

  assert.deepEqual(
    after.identity,
    accountIdentity(accountA),
  );

  assert.equal(
    f.controller.getSnapshot().status,
    "ready",
  );

  assert.deepEqual(f.calls, []);
});

test("TC-140 same-guest revalidation preserves identity generation", async () => {
  const f = fixture({
    identity: guest,
  });

  await f.controller.initialize();

  const before = f.controller.beginAttempt();

  await f.controller.revalidateIdentity();

  const after = f.controller.beginAttempt();

  assert.equal(
    after.generation,
    before.generation,
  );

  assert.deepEqual(after.identity, guest);

  assert.deepEqual(f.calls, []);
});

test("TC-141 existing account attempt remains valid after matching revalidation", async () => {
  const f = fixture();

  await f.controller.initialize();

  const attempt = f.controller.beginAttempt();

  await f.controller.revalidateIdentity();

  const result =
    await f.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  assert.deepEqual(result, {
    ok: true,
    destination: "account",
    pending: true,
  });

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [opening],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [opening],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [],
  );

  assert.deepEqual(
    f.controller.getRecoveryEntries(),
    [],
  );
});

test("TC-142 existing guest attempt remains valid after matching revalidation", async () => {
  const f = fixture({
    identity: guest,
  });

  await f.controller.initialize();

  const attempt = f.controller.beginAttempt();

  await f.controller.revalidateIdentity();

  const result =
    await f.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  assert.deepEqual(result, {
    ok: true,
    destination: "guest",
    pending: false,
  });

  assert.deepEqual(
    f.store.getGuest().completed,
    [opening],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [],
  );

  assert.deepEqual(f.calls, []);
});

test("TC-143 Account A-to-B revalidation invalidates original attempt ownership", async () => {
  let identity = accountIdentity(accountA);

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  f.store.recordAccount(accountA, [redirect]);
  f.store.recordAccount(accountB, [claim]);

  await f.controller.initialize();

  const attempt = f.controller.beginAttempt();

  identity = accountIdentity(accountB);

  await f.controller.revalidateIdentity();

  const current = f.controller.beginAttempt();

  assert.ok(
    current.generation > attempt.generation,
  );

  assert.deepEqual(
    current.identity,
    accountIdentity(accountB),
  );

  const result =
    await f.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [redirect],
  );

  assert.deepEqual(
    f.store.getAccount(accountB).completed,
    [claim],
  );

  assert.deepEqual(
    f.controller.getSnapshot().completed,
    [claim],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );

  assert.deepEqual(f.calls, []);
});

test("TC-144 guest-to-account revalidation invalidates original guest attempt", async () => {
  let identity = guest;

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  f.store.recordGuest([redirect]);

  await f.controller.initialize();

  const attempt = f.controller.beginAttempt();

  identity = accountIdentity(accountA);

  await f.controller.revalidateIdentity();

  assert.ok(
    f.controller.beginAttempt().generation >
      attempt.generation,
  );

  const result =
    await f.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  assert.deepEqual(
    f.store.getGuest().completed,
    [redirect],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );

  assert.deepEqual(f.calls, []);
});

test("TC-145 account-to-guest revalidation invalidates authenticated attempt", async () => {
  let identity = accountIdentity(accountA);

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  f.store.recordAccount(accountA, [redirect]);

  await f.controller.initialize();

  const attempt = f.controller.beginAttempt();

  identity = guest;

  await f.controller.revalidateIdentity();

  assert.ok(
    f.controller.beginAttempt().generation >
      attempt.generation,
  );

  const result =
    await f.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [redirect],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [redirect],
  );

  assert.deepEqual(
    f.store.getGuest().completed,
    [],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );

  assert.deepEqual(f.calls, []);
});

test("TC-146 provider change during revalidation invalidates original ownership", async () => {
  let identity = accountIdentity(accountA);

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  await f.controller.initialize();

  const attempt = f.controller.beginAttempt();

  identity = accountIdentity(sitesAccount);

  await f.controller.revalidateIdentity();

  assert.ok(
    f.controller.beginAttempt().generation >
      attempt.generation,
  );

  assert.deepEqual(
    f.controller.getSnapshot().identity,
    accountIdentity(sitesAccount),
  );

  const result =
    await f.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [],
  );

  assert.deepEqual(
    f.store.getAccount(sitesAccount).completed,
    [],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );
});

test("TC-147 unknown identity during revalidation invalidates previously confirmed ownership", async () => {
  let identity = accountIdentity(accountA);

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },
  });

  f.store.recordAccount(accountA, [redirect]);

  await f.controller.initialize();

  const attempt = f.controller.beginAttempt();

  identity = unknownIdentity("network");

  await f.controller.revalidateIdentity();

  const snapshot = f.controller.getSnapshot();

  assert.equal(snapshot.status, "offline");

  assert.equal(snapshot.identity.kind, "unknown");

  assert.deepEqual(snapshot.completed, []);
  assert.deepEqual(snapshot.pending, []);

  assert.ok(
    f.controller.beginAttempt().generation >
      attempt.generation,
  );

  // Recover the same account.
  // The original attempt must remain invalid.
  identity = accountIdentity(accountA);

  await f.controller.revalidateIdentity();

  const result =
    await f.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [redirect],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );
});

test("TC-148 revalidation immediately hides previously displayed progress", {
  timeout: 3000,
}, async () => {
  let identityCalls = 0;

  const wait = deferred();

  const f = fixture({
    async resolveIdentity() {
      identityCalls++;

      if (identityCalls === 1) {
        return accountIdentity(accountA);
      }

      return wait.promise;
    },
  });

  f.store.recordAccount(accountA, [opening]);

  await f.controller.initialize();

  assert.equal(
    f.controller.isCompleted(opening),
    true,
  );

  const refreshing =
    f.controller.revalidateIdentity();

  try {
    const snapshot =
      f.controller.getSnapshot();

    assert.equal(snapshot.status, "loading");

    assert.equal(
      snapshot.identity.kind,
      "unknown",
    );

    assert.deepEqual(snapshot.completed, []);
    assert.deepEqual(snapshot.pending, []);

    assert.equal(
      f.controller.isCompleted(opening),
      false,
    );

    // Persistent progress must remain intact.
    assert.deepEqual(
      f.store.getAccount(accountA).completed,
      [opening],
    );

    assert.deepEqual(
      f.controller.recordCompletion([redirect]),
      {
        ok: false,
        reason: "not-ready",
      },
    );

    await f.controller.synchronize();

    assert.deepEqual(f.calls, []);

  } finally {
    wait.resolve(accountIdentity(accountA));

    await refreshing;
  }

  assert.equal(
    f.controller.isCompleted(opening),
    true,
  );

  assert.equal(
    f.controller.getSnapshot().status,
    "ready",
  );
});

test("TC-149 matching identity revalidation reloads current persistent progress", async () => {
  const f = fixture();

  f.store.recordAccount(accountA, [opening]);

  await f.controller.initialize();

  const before = f.controller.beginAttempt();

  // Simulate a storage update outside
  // the current controller instance.
  const external =
    new TrainingProgressStore(f.storage);

  external.recordAccount(accountA, [redirect]);

  external.recordUnassigned([claim]);

  assert.deepEqual(
    f.controller.getSnapshot().completed,
    [opening],
  );

  await f.controller.revalidateIdentity();

  const snapshot = f.controller.getSnapshot();

  assert.deepEqual(
    snapshot.completed,
    [opening, redirect],
  );

  assert.deepEqual(
    snapshot.pending,
    [opening, redirect],
  );

  assert.equal(snapshot.unassignedCount, 1);

  assert.equal(
    f.controller.beginAttempt().generation,
    before.generation,
  );

  assert.deepEqual(f.calls, []);
});

test("TC-150 overlapping revalidation calls share one identity request", {
  timeout: 3000,
}, async () => {
  let identityCalls = 0;

  const wait = deferred();
  const started = deferred();

  const f = fixture({
    async resolveIdentity() {
      identityCalls++;

      if (identityCalls === 1) {
        return accountIdentity(accountA);
      }

      started.resolve();

      return wait.promise;
    },
  });

  await f.controller.initialize();

  const first =
    f.controller.revalidateIdentity();

  try {
    const second =
      f.controller.revalidateIdentity();

    const third =
      f.controller.revalidateIdentity();

    assert.equal(first, second);
    assert.equal(second, third);

    await started.promise;

    assert.equal(identityCalls, 2);

  } finally {
    wait.resolve(accountIdentity(accountA));

    await first;
  }

  assert.equal(
    f.controller.getSnapshot().status,
    "ready",
  );
});

test("TC-151 forced refresh supersedes outstanding routine revalidation", {
  timeout: 3000,
}, async () => {
  let identityCalls = 0;

  const oldWait = deferred();
  const oldStarted = deferred();

  const f = fixture({
    async resolveIdentity() {
      identityCalls++;

      if (identityCalls === 1) {
        return accountIdentity(accountA);
      }

      if (identityCalls === 2) {
        oldStarted.resolve();

        return oldWait.promise;
      }

      return accountIdentity(accountB);
    },
  });

  f.store.recordAccount(accountA, [opening]);
  f.store.recordAccount(accountB, [redirect]);

  await f.controller.initialize();

  const attempt = f.controller.beginAttempt();

  const old =
    f.controller.revalidateIdentity();

  try {
    await oldStarted.promise;

    const forced =
      f.controller.refreshIdentity();

    assert.notEqual(old, forced);

    await forced;

    assert.equal(identityCalls, 3);

    assert.deepEqual(
      f.controller.getSnapshot().identity,
      accountIdentity(accountB),
    );

    assert.deepEqual(
      f.controller.getSnapshot().completed,
      [redirect],
    );

    assert.ok(
      f.controller.beginAttempt().generation >
        attempt.generation,
    );

  } finally {
    oldWait.resolve(accountIdentity(accountA));

    await old;
  }

  // The old Account A response must not
  // replace the newer Account B identity.
  assert.deepEqual(
    f.controller.getSnapshot().identity,
    accountIdentity(accountB),
  );

  assert.deepEqual(
    f.controller.getSnapshot().completed,
    [redirect],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [opening],
  );
});

test("TC-152 outdated revalidation cleanup cannot clear newer forced refresh", {
  timeout: 3000,
}, async () => {
  let identityCalls = 0;

  const oldWait = deferred();
  const newWait = deferred();

  const oldStarted = deferred();
  const newStarted = deferred();

  const f = fixture({
    async resolveIdentity() {
      identityCalls++;

      if (identityCalls === 1) {
        return accountIdentity(accountA);
      }

      if (identityCalls === 2) {
        oldStarted.resolve();

        return oldWait.promise;
      }

      newStarted.resolve();

      return newWait.promise;
    },
  });

  await f.controller.initialize();

  const old =
    f.controller.revalidateIdentity();

  await oldStarted.promise;

  const forced =
    f.controller.refreshIdentity();

  try {
    await newStarted.promise;

    oldWait.resolve(accountIdentity(accountA));

    await old;

    const snapshot =
      f.controller.getSnapshot();

    assert.equal(snapshot.status, "loading");

    assert.equal(
      snapshot.identity.kind,
      "unknown",
    );

    // These requests must still share
    // the outstanding forced refresh.
    assert.equal(
      f.controller.revalidateIdentity(),
      forced,
    );

    assert.equal(
      f.controller.refreshIdentity(),
      forced,
    );

    assert.equal(identityCalls, 3);

  } finally {
    oldWait.resolve(accountIdentity(accountA));

    newWait.resolve(accountIdentity(accountB));

    await Promise.all([old, forced]);
  }

  assert.deepEqual(
    f.controller.getSnapshot().identity,
    accountIdentity(accountB),
  );

  assert.equal(
    f.controller.getSnapshot().status,
    "ready",
  );
});

test("TC-153 revalidation shares an already active forced identity refresh", {
  timeout: 3000,
}, async () => {
  let identityCalls = 0;

  const wait = deferred();

  const f = fixture({
    async resolveIdentity() {
      identityCalls++;

      if (identityCalls === 1) {
        return accountIdentity(accountA);
      }

      return wait.promise;
    },
  });

  await f.controller.initialize();

  const before =
    f.controller.beginAttempt();

  const forced =
    f.controller.refreshIdentity();

  try {
    const routine =
      f.controller.revalidateIdentity();

    assert.equal(routine, forced);

  } finally {
    wait.resolve(accountIdentity(accountA));

    await forced;
  }

  assert.equal(identityCalls, 2);

  // Forced refresh intentionally invalidates
  // previous attempts, even for the same account.
  assert.ok(
    f.controller.beginAttempt().generation >
      before.generation,
  );

  assert.deepEqual(
    f.controller.getSnapshot().identity,
    accountIdentity(accountA),
  );
});

test("TC-154 canceled revalidation cannot publish late identity results", {
  timeout: 3000,
}, async () => {
  let identityCalls = 0;

  const wait = deferred();
  const started = deferred();

  const f = fixture({
    async resolveIdentity() {
      identityCalls++;

      if (identityCalls === 1) {
        return accountIdentity(accountA);
      }

      started.resolve();

      return wait.promise;
    },
  });

  f.store.recordAccount(accountA, [opening]);
  f.store.recordAccount(accountB, [redirect]);

  await f.controller.initialize();

  const refreshing =
    f.controller.revalidateIdentity();

  try {
    await started.promise;

    f.abort.abort();

    const notifications = f.snapshots.length;

    wait.resolve(accountIdentity(accountB));

    await refreshing;

    const snapshot =
      f.controller.getSnapshot();

    assert.equal(snapshot.status, "disposed");

    assert.equal(
      snapshot.identity.kind,
      "unknown",
    );

    assert.deepEqual(snapshot.completed, []);
    assert.deepEqual(snapshot.pending, []);

    assert.equal(
      f.snapshots.length,
      notifications,
    );

    assert.deepEqual(
      f.store.getAccount(accountA).completed,
      [opening],
    );

    assert.deepEqual(
      f.store.getAccount(accountB).completed,
      [redirect],
    );

    await f.controller.revalidateIdentity();

    assert.equal(identityCalls, 2);

  } finally {
    f.abort.abort();

    wait.resolve(accountIdentity(accountB));

    await refreshing;
  }
});

test("TC-155 storage failure during matching revalidation invalidates original ownership", async () => {
  const map = new Map();

  let rejectRead = false;

  const storage = {
    getItem(key) {
      if (
        rejectRead &&
        key === accountStorageKey(accountA)
      ) {
        throw new Error(
          "Account storage read failed",
        );
      }

      return map.get(key) ?? null;
    },

    setItem(key, value) {
      map.set(key, value);
    },
  };

  const f = fixture({ storage });

  f.store.recordAccount(accountA, [redirect]);

  await f.controller.initialize();

  const attempt = f.controller.beginAttempt();

  rejectRead = true;

  await f.controller.revalidateIdentity();

  const snapshot = f.controller.getSnapshot();

  assert.equal(
    snapshot.status,
    "storage-error",
  );

  assert.equal(
    snapshot.identity.kind,
    "unknown",
  );

  assert.deepEqual(snapshot.completed, []);
  assert.deepEqual(snapshot.pending, []);

  assert.ok(
    f.controller.beginAttempt().generation >
      attempt.generation,
  );

  rejectRead = false;

  // Restore storage access and identity.
  await f.controller.revalidateIdentity();

  assert.deepEqual(
    f.controller.getSnapshot().completed,
    [redirect],
  );

  const result =
    await f.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [redirect],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );

  assert.deepEqual(f.calls, []);
});

test("TC-156 completion during active identity revalidation remains unassigned", {
  timeout: 3000,
}, async () => {
  let identityCalls = 0;

  const wait = deferred();
  const started = deferred();

  const f = fixture({
    async resolveIdentity() {
      identityCalls++;

      if (identityCalls === 1) {
        return accountIdentity(accountA);
      }

      started.resolve();

      return wait.promise;
    },
  });

  await f.controller.initialize();

  const attempt = f.controller.beginAttempt();

  const refreshing =
    f.controller.revalidateIdentity();

  try {
    await started.promise;

    const result =
      await f.controller.recordVerifiedCompletion(
        [opening],
        attempt,
      );

    assert.deepEqual(result, {
      ok: true,
      destination: "unassigned",
      pending: false,
    });

    assert.deepEqual(
      f.store.getUnassigned().completed,
      [opening],
    );

    assert.deepEqual(
      f.store.getAccount(accountA).completed,
      [],
    );

    assert.deepEqual(
      f.controller.getRecoveryEntries(),
      [],
    );

    assert.equal(identityCalls, 2);

  } finally {
    wait.resolve(accountIdentity(accountA));

    await refreshing;
  }

  // Matching revalidation must not
  // automatically import uncertain records.
  assert.deepEqual(
    f.controller.getSnapshot().completed,
    [],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );

  assert.equal(
    f.controller.beginAttempt().generation,
    attempt.generation,
  );

  assert.deepEqual(f.calls, []);
});

test("TC-157 outdated synchronization cannot modify account selected through revalidation", {
  timeout: 3000,
}, async () => {
  let identity = accountIdentity(accountA);

  const oldGet = deferred();
  const oldStarted = deferred();

  const f = fixture({
    async resolveIdentity() {
      return identity;
    },

    async load(account) {
      if (account.userId === accountA.userId) {
        oldStarted.resolve();

        return oldGet.promise;
      }

      return success([redirect]);
    },
  });

  f.store.recordAccount(accountA, [opening]);
  f.store.recordAccount(accountB, [redirect]);

  await f.controller.initialize();

  const oldSync =
    f.controller.synchronize();

  try {
    await oldStarted.promise;

    identity = accountIdentity(accountB);

    await f.controller.revalidateIdentity();

    assert.deepEqual(
      f.controller.getSnapshot().identity,
      accountIdentity(accountB),
    );

    assert.deepEqual(
      f.controller.getSnapshot().completed,
      [redirect],
    );

    // This response belongs to Account A.
    oldGet.resolve(success([opening, claim]));

    await oldSync;

    assert.deepEqual(
      f.controller.getSnapshot().completed,
      [redirect],
    );

    assert.deepEqual(
      f.store.getAccount(accountA).completed,
      [opening],
    );

    assert.deepEqual(
      f.store.getAccount(accountA).pending,
      [opening],
    );

    assert.deepEqual(
      f.store.getAccount(accountB).completed,
      [redirect],
    );

    await f.controller.synchronize();

    assert.equal(queueGets(f).length, 2);
    assert.equal(queuePosts(f).length, 0);

    assert.deepEqual(
      f.store.getAccount(accountB).pending,
      [],
    );

    assert.equal(
      f.controller.getSnapshot().status,
      "ready",
    );

  } finally {
    oldGet.resolve(success([opening]));

    await oldSync;
  }
});

test("TC-158 synchronization identity-unavailable failure hides stale progress and invalidates attempts", async () => {
  const f = fixture({
    load() {
      return failure("identity-unavailable");
    },
  });

  f.store.recordAccount(accountA, [redirect]);

  await f.controller.initialize();

  const attempt = f.controller.beginAttempt();

  await f.controller.synchronize();

  const snapshot = f.controller.getSnapshot();

  assert.equal(
    snapshot.status,
    "identity-unavailable",
  );

  assert.equal(
    snapshot.failure,
    "identity-unavailable",
  );

  assert.equal(
    snapshot.identity.kind,
    "unknown",
  );

  assert.deepEqual(snapshot.completed, []);
  assert.deepEqual(snapshot.pending, []);

  assert.equal(
    f.controller.isCompleted(redirect),
    false,
  );

  assert.ok(
    f.controller.beginAttempt().generation >
      attempt.generation,
  );

  assert.deepEqual(
    f.controller.recordCompletion([opening]),
    {
      ok: false,
      reason: "identity-unavailable",
    },
  );

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [redirect],
  );

  assert.deepEqual(
    f.store.getAccount(accountA).pending,
    [redirect],
  );

  // Recover the same identity.
  await f.controller.revalidateIdentity();

  const result =
    await f.controller.recordVerifiedCompletion(
      [opening],
      attempt,
    );

  // The original attempt cannot be restored
  // simply by recovering the same account.
  assert.deepEqual(result, {
    ok: true,
    destination: "unassigned",
    pending: false,
  });

  assert.deepEqual(
    f.store.getAccount(accountA).completed,
    [redirect],
  );

  assert.deepEqual(
    f.store.getUnassigned().completed,
    [opening],
  );

  assert.equal(queuePosts(f).length, 0);
});




// ============================================================
// Explicit progress review — TC-159 to TC-176
// ============================================================

function requireImportReview(controller, source) {
  const result = controller.getImportReview(source);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.review;
}

test("TC-159 reviews guest source records", async () => {
  const f = fixture();
  f.store.recordGuest([redirect, opening, opening]);
  f.store.recordUnassigned([claim]);
  await f.controller.initialize();
  const review = requireImportReview(f.controller, "guest");
  assert.equal(review.source, "guest");
  assert.deepEqual(review.records, [
    { id: opening, alreadyCompleted: false },
    { id: redirect, alreadyCompleted: false },
  ]);
});

test("TC-160 reviews historical source records", async () => {
  const f = fixture();
  f.storage.setItem(TRAINING_STORAGE_KEYS.v1, JSON.stringify([redirect, claim]));
  f.store.recordGuest([opening]);
  await f.controller.initialize();
  const review = requireImportReview(f.controller, "legacy");
  assert.equal(review.source, "legacy");
  assert.deepEqual(review.records, [
    { id: claim, alreadyCompleted: false },
    { id: redirect, alreadyCompleted: false },
  ]);
});

test("TC-161 reviews unassigned source records", async () => {
  const f = fixture();
  f.store.recordUnassigned([redirect, claim]);
  f.store.recordGuest([opening]);
  await f.controller.initialize();
  const review = requireImportReview(f.controller, "unassigned");
  assert.equal(review.source, "unassigned");
  assert.deepEqual(review.records, [
    { id: claim, alreadyCompleted: false },
    { id: redirect, alreadyCompleted: false },
  ]);
});

test("TC-162 empty sources return empty reviews", async () => {
  const f = fixture();
  await f.controller.initialize();
  for (const source of ["guest", "legacy", "unassigned"]) {
    const review = requireImportReview(f.controller, source);
    assert.equal(review.source, source);
    assert.deepEqual(review.records, []);
  }
  assert.equal(f.map.size, 0);
});

test("TC-163 identifies already completed account records", async () => {
  const f = fixture();
  f.store.recordGuest([opening, redirect]);
  f.store.reconcileAccount(accountA, [opening]);
  f.store.reconcileAccount(accountB, [redirect]);
  await f.controller.initialize();
  assert.deepEqual(requireImportReview(f.controller, "guest").records, [
    { id: opening, alreadyCompleted: true },
    { id: redirect, alreadyCompleted: false },
  ]);
});

test("TC-164 identifies pending account records as completed", async () => {
  const f = fixture();
  f.store.recordGuest([opening, redirect]);
  f.store.recordAccount(accountA, [opening]);
  await f.controller.initialize();
  assert.deepEqual(requireImportReview(f.controller, "guest").records, [
    { id: opening, alreadyCompleted: true },
    { id: redirect, alreadyCompleted: false },
  ]);
  assert.deepEqual(f.store.getAccount(accountA).pending, [opening]);
});

test("TC-165 review reads latest persistent account progress", async () => {
  const f = fixture();
  f.store.recordGuest([opening]);
  await f.controller.initialize();
  const external = new TrainingProgressStore(f.storage);
  external.recordAccount(accountA, [opening]);
  assert.deepEqual(f.controller.getSnapshot().completed, []);
  assert.deepEqual(requireImportReview(f.controller, "guest").records, [
    { id: opening, alreadyCompleted: true },
  ]);
});

test("TC-166 review preserves original storage records without writes", async () => {
  const map = new Map();
  let writes = 0;
  const f = fixture({ storage: {
    getItem(key) { return map.get(key) ?? null; },
    setItem(key, value) { writes++; map.set(key, value); },
  } });
  f.storage.setItem(TRAINING_STORAGE_KEYS.v1, JSON.stringify([claim]));
  f.store.recordGuest([opening]);
  f.store.recordUnassigned([redirect]);
  f.store.recordAccount(accountA, [claim]);
  f.store.recordAccount(accountB, [redirect]);
  new TrainingCompletionJournal(f.storage).stage([opening]);
  await f.controller.initialize();
  const before = new Map(map);
  const beforeWrites = writes;
  const snapshot = f.controller.getSnapshot();
  for (const source of ["guest", "legacy", "unassigned"]) {
    requireImportReview(f.controller, source);
  }
  assert.deepEqual(map, before);
  assert.equal(writes, beforeWrites);
  assert.deepEqual(f.controller.getSnapshot(), snapshot);
});

test("TC-167 review performs no identity or training API requests", async () => {
  let identityCalls = 0;
  const f = fixture({ async resolveIdentity() {
    identityCalls++;
    return accountIdentity();
  } });
  f.store.recordGuest([opening]);
  await f.controller.initialize();
  for (const source of ["guest", "legacy", "unassigned"]) {
    requireImportReview(f.controller, source);
  }
  assert.equal(identityCalls, 1);
  assert.deepEqual(f.calls, []);
});

test("TC-168 guest import review is rejected", async () => {
  const f = fixture({ identity: guest });
  f.store.recordGuest([opening]);
  await f.controller.initialize();
  assert.deepEqual(f.controller.getImportReview("guest"), {
    ok: false, reason: "authentication-required",
  });
});

test("TC-169 unknown identity import review is rejected", async () => {
  const f = fixture({ identity: unknownIdentity() });
  await f.controller.initialize();
  assert.deepEqual(f.controller.getImportReview("guest"), {
    ok: false, reason: "identity-unavailable",
  });
});

test("TC-170 review before initialization is rejected", () => {
  const f = fixture();
  assert.deepEqual(f.controller.getImportReview("guest"), {
    ok: false, reason: "not-ready",
  });
  assert.equal(f.map.size, 0);
  assert.deepEqual(f.calls, []);
});

test("TC-171 review during identity revalidation is rejected", { timeout: 3000 }, async () => {
  const wait = deferred();
  let identityCalls = 0;
  const f = fixture({ async resolveIdentity() {
    return ++identityCalls === 1 ? accountIdentity() : wait.promise;
  } });
  await f.controller.initialize();
  const refreshing = f.controller.revalidateIdentity();
  try {
    assert.equal(f.controller.getSnapshot().status, "loading");
    assert.deepEqual(f.controller.getImportReview("guest"), {
      ok: false, reason: "not-ready",
    });
  } finally {
    wait.resolve(accountIdentity());
    await refreshing;
  }
  requireImportReview(f.controller, "guest");
});

test("TC-172 disposed controller review is rejected", async () => {
  const f = fixture();
  await f.controller.initialize();
  f.abort.abort();
  assert.deepEqual(f.controller.getImportReview("guest"), {
    ok: false, reason: "aborted",
  });
});

test("TC-173 invalid import sources are rejected", async () => {
  const f = fixture();
  f.store.recordUnassigned([opening]);
  await f.controller.initialize();
  const before = new Map(f.map);
  for (const source of [null, undefined, "", "account", "unknown", 123, {}]) {
    assert.deepEqual(f.controller.getImportReview(source), {
      ok: false, reason: "invalid-source",
    });
  }
  assert.deepEqual(f.map, before);
});

test("TC-174 malformed source storage is preserved during review failure", async () => {
  const f = fixture();
  await f.controller.initialize();
  for (const [source, key] of [["guest", TRAINING_STORAGE_KEYS.guest],
    ["legacy", TRAINING_STORAGE_KEYS.legacy],
    ["unassigned", TRAINING_STORAGE_KEYS.unassigned]]) {
    f.storage.setItem(key, "{invalid-json");
    const before = new Map(f.map);
    assert.deepEqual(f.controller.getImportReview(source), {
      ok: false, reason: "storage-error",
    });
    assert.deepEqual(f.map, before);
    assert.equal(f.controller.getSnapshot().status, "storage-error");
  }
  assert.deepEqual(f.calls, []);
});

test("TC-175 account storage read failure is reported safely", async () => {
  const map = new Map();
  let rejectRead = false;
  const f = fixture({ storage: {
    getItem(key) {
      if (rejectRead && key === accountStorageKey(accountA)) {
        throw new Error("Account read failed");
      }
      return map.get(key) ?? null;
    },
    setItem(key, value) { map.set(key, value); },
  } });
  f.store.recordGuest([opening]);
  f.store.recordAccount(accountA, [redirect]);
  await f.controller.initialize();
  const before = new Map(map);
  rejectRead = true;
  assert.deepEqual(f.controller.getImportReview("guest"), {
    ok: false, reason: "storage-error",
  });
  assert.equal(f.controller.getSnapshot().status, "storage-error");
  assert.deepEqual(map, before);
  assert.deepEqual(f.calls, []);
});

test("TC-176 review captures account and current identity generation", async () => {
  let identity = accountIdentity(accountA);
  const f = fixture({ async resolveIdentity() { return identity; } });
  f.store.recordGuest([opening]);
  await f.controller.initialize();
  const first = requireImportReview(f.controller, "guest");
  assert.deepEqual(first.account, accountA);
  assert.equal(first.generation, f.controller.beginAttempt().generation);
  assert.ok(Number.isInteger(first.generation) && first.generation > 0);
  await f.controller.revalidateIdentity();
  assert.equal(requireImportReview(f.controller, "guest").generation, first.generation);
  identity = accountIdentity(sitesAccount);
  await f.controller.revalidateIdentity();
  const second = requireImportReview(f.controller, "guest");
  assert.deepEqual(second.account, sitesAccount);
  assert.equal(second.generation, f.controller.beginAttempt().generation);
  assert.ok(second.generation > first.generation);
  assert.deepEqual(first.account, accountA);
  assert.deepEqual(f.calls, []);
});

// ============================================================
// Verified progress import — TC-177 to TC-216
// ============================================================

async function importFixture(options = {}) {
  const f = fixture(options);
  f.store.recordGuest([opening, redirect]);
  await f.controller.initialize();
  return { ...f, review: requireImportReview(f.controller, "guest") };
}

function assertImportRejected(result, reason) {
  assert.deepEqual(result, { ok: false, reason });
}

function assertImportEmpty(f) {
  assert.deepEqual(f.store.getAccount(accountA).completed, []);
  assert.deepEqual(f.store.getAccount(accountB).completed, []);
  assert.deepEqual(f.calls, []);
}

function importDeferredFixture() {
  const wait = deferred();
  const started = deferred();
  let calls = 0;
  let identity = accountIdentity();
  return { wait, started, setIdentity(value) { identity = value; }, options: {
    async resolveIdentity() {
      calls++;
      if (calls === 2) {
        started.resolve();
        return wait.promise;
      }
      return identity;
    },
  } };
}

test("TC-177 selectively imports guest progress", async () => {
  const f = await importFixture();
  assert.deepEqual(await f.controller.importVerifiedProgress(f.review, [opening], true),
    { ok: true, imported: [opening], skipped: [], pending: true });
  assert.deepEqual(f.store.getAccount(accountA).completed, [opening]);
  assert.deepEqual(f.store.getAccount(accountA).pending, [opening]);
  assert.deepEqual(f.store.getGuest().completed, [opening, redirect]);
  assert.deepEqual(f.calls, []);
});

test("TC-178 imports historical progress without altering legacy records", async () => {
  const f = fixture();
  f.storage.setItem(TRAINING_STORAGE_KEYS.v1, JSON.stringify([opening, redirect]));
  await f.controller.initialize();
  const before = [...f.map];
  const review = requireImportReview(f.controller, "legacy");
  assert.deepEqual(await f.controller.importVerifiedProgress(review, [redirect], true),
    { ok: true, imported: [redirect], skipped: [], pending: true });
  for (const [key, raw] of before) assert.equal(f.storage.getItem(key), raw);
  assert.deepEqual(f.store.getAccount(accountA).pending, [redirect]);
});

test("TC-179 imports unassigned progress without consuming the source", async () => {
  const f = fixture();
  f.store.recordUnassigned([opening, redirect]);
  await f.controller.initialize();
  const raw = f.storage.getItem(TRAINING_STORAGE_KEYS.unassigned);
  const review = requireImportReview(f.controller, "unassigned");
  assert.deepEqual(await f.controller.importVerifiedProgress(review, [opening], true),
    { ok: true, imported: [opening], skipped: [], pending: true });
  assert.equal(f.storage.getItem(TRAINING_STORAGE_KEYS.unassigned), raw);
  assert.deepEqual(f.store.getUnassigned().pending, []);
});

test("TC-180 imports normalized unique selections and notifies observers", async () => {
  const f = await importFixture();
  const before = f.snapshots.length;
  assert.deepEqual(await f.controller.importVerifiedProgress(f.review, [redirect, opening, opening], true),
    { ok: true, imported: [opening, redirect], skipped: [], pending: true });
  assert.ok(f.snapshots.length > before);
  assert.deepEqual(f.snapshots.at(-1).completed, [opening, redirect]);
  assert.deepEqual(f.snapshots.at(-1).pending, [opening, redirect]);
  assert.equal(f.snapshots.at(-1).status, "pending");
});

test("TC-181 imports into Sites account without changing local accounts", async () => {
  const f = await importFixture({ identity: accountIdentity(sitesAccount) });
  f.store.recordAccount(accountA, [claim]);
  f.store.recordAccount(accountB, [redirect]);
  const a = f.store.getAccount(accountA);
  const b = f.store.getAccount(accountB);
  assert.equal((await f.controller.importVerifiedProgress(f.review, [opening], true)).ok, true);
  assert.deepEqual(f.store.getAccount(sitesAccount).pending, [opening]);
  assert.deepEqual(f.store.getAccount(accountA), a);
  assert.deepEqual(f.store.getAccount(accountB), b);
});

test("TC-182 preserves unrelated completed and pending account records", async () => {
  const f = await importFixture();
  f.store.recordAccount(accountA, [claim]);
  f.store.reconcileAccount(accountA, ["lesson:alignment"]);
  assert.equal((await f.controller.importVerifiedProgress(f.review, [opening], true)).ok, true);
  assert.deepEqual(f.store.getAccount(accountA).completed, ["lesson:alignment", claim, opening]);
  assert.deepEqual(f.store.getAccount(accountA).pending, [claim, opening]);
});

test("TC-183 requires literal true confirmation without identity requests", async () => {
  let calls = 0;
  const f = await importFixture({ async resolveIdentity() { calls++; return accountIdentity(); } });
  const before = [...f.map];
  for (const value of [false, undefined, null, 1, "true"]) {
    assertImportRejected(await f.controller.importVerifiedProgress(f.review, [opening], value), "confirmation-required");
  }
  assert.equal(calls, 1);
  assert.deepEqual([...f.map], before);
});

test("TC-184 rejects an empty selection", async () => {
  const f = await importFixture();
  assertImportRejected(await f.controller.importVerifiedProgress(f.review, [], true), "invalid-item");
  assertImportEmpty(f);
});

test("TC-185 rejects non-array selections", async () => {
  const f = await importFixture();
  for (const value of [null, undefined, opening, { 0: opening, length: 1 }]) {
    assertImportRejected(await f.controller.importVerifiedProgress(f.review, value, true), "invalid-item");
  }
  assertImportEmpty(f);
});

test("TC-186 rejects invalid identifiers in mixed selections", async () => {
  const f = await importFixture();
  for (const value of ["", "../invalid", 123, null, "a".repeat(81)]) {
    assertImportRejected(await f.controller.importVerifiedProgress(f.review, [opening, value], true), "invalid-item");
  }
  assertImportEmpty(f);
});

test("TC-187 rejects unreviewed identifiers without partial import", async () => {
  const f = await importFixture();
  assertImportRejected(await f.controller.importVerifiedProgress(f.review, [opening, claim], true), "not-reviewed");
  assertImportEmpty(f);
});

test("TC-188 newly available source records require a new review", async () => {
  const f = await importFixture();
  f.store.recordGuest([claim]);
  assertImportRejected(await f.controller.importVerifiedProgress(f.review, [claim], true), "not-reviewed");
  assertImportEmpty(f);
  const fresh = requireImportReview(f.controller, "guest");
  assert.equal((await f.controller.importVerifiedProgress(fresh, [claim], true)).ok, true);
});

test("TC-189 rejects fabricated review copies", async () => {
  const f = await importFixture();
  for (const review of [structuredClone(f.review), {}, null, undefined]) {
    assertImportRejected(await f.controller.importVerifiedProgress(review, [opening], true), "invalid-review");
  }
  assertImportEmpty(f);
});

test("TC-190 rejects reviews issued by another controller", async () => {
  const first = await importFixture();
  const second = await importFixture();
  assertImportRejected(await second.controller.importVerifiedProgress(first.review, [opening], true), "invalid-review");
  assertImportEmpty(second);
});

test("TC-191 rejects modified account and provider metadata", async () => {
  const f = await importFixture();
  f.review.account.userId = accountB.userId;
  assertImportRejected(await f.controller.importVerifiedProgress(f.review, [opening], true), "invalid-review");
  f.review.account.userId = accountA.userId;
  f.review.account.provider = "sites";
  assertImportRejected(await f.controller.importVerifiedProgress(f.review, [opening], true), "invalid-review");
  assertImportEmpty(f);
});

test("TC-192 rejects modified source and generation metadata", async () => {
  const f = await importFixture();
  f.review.source = "unassigned";
  assertImportRejected(await f.controller.importVerifiedProgress(f.review, [opening], true), "invalid-review");
  f.review.source = "guest";
  f.review.generation++;
  assertImportRejected(await f.controller.importVerifiedProgress(f.review, [opening], true), "invalid-review");
  assertImportEmpty(f);
});

test("TC-193 rejects altered record eligibility and record lists", async () => {
  const f = await importFixture();
  f.review.records[0].alreadyCompleted = true;
  assertImportRejected(await f.controller.importVerifiedProgress(f.review, [opening], true), "invalid-review");
  f.review.records[0].alreadyCompleted = false;
  f.review.records[0].id = claim;
  assertImportRejected(await f.controller.importVerifiedProgress(f.review, [claim], true), "invalid-review");
  f.review.records.pop();
  assertImportRejected(await f.controller.importVerifiedProgress(f.review, [opening], true), "invalid-review");
  assertImportEmpty(f);
});

test("TC-194 forced identity refresh invalidates even same-account reviews", async () => {
  const f = await importFixture();
  await f.controller.refreshIdentity();
  assertImportRejected(await f.controller.importVerifiedProgress(f.review, [opening], true), "stale-review");
  assertImportEmpty(f);
});

test("TC-195 successful import performs fresh identity verification only", async () => {
  let calls = 0;
  const f = await importFixture({ async resolveIdentity() { calls++; return accountIdentity(); } });
  assert.equal(calls, 1);
  assert.equal((await f.controller.importVerifiedProgress(f.review, [opening], true)).ok, true);
  assert.equal(calls, 2);
  assert.deepEqual(f.calls, []);
});

test("TC-196 fresh account mismatch rejects import and hides stale progress", async () => {
  let identity = accountIdentity();
  const f = await importFixture({ async resolveIdentity() { return identity; } });
  f.controller.recordCompletion([claim]);
  identity = accountIdentity(accountB);
  assertImportRejected(await f.controller.importVerifiedProgress(f.review, [opening], true), "account-changed");
  assert.deepEqual(f.store.getAccount(accountA).completed, [claim]);
  assert.deepEqual(f.store.getAccount(accountB).completed, []);
  assert.deepEqual(f.controller.getSnapshot().completed, []);
  assert.equal(f.controller.getSnapshot().status, "account-changed");
});

test("TC-197 fresh sign-out prevents account or guest attribution", async () => {
  let identity = accountIdentity();
  const f = await importFixture({ async resolveIdentity() { return identity; } });
  identity = guest;
  assertImportRejected(await f.controller.importVerifiedProgress(f.review, [opening], true), "account-changed");
  assertImportEmpty(f);
  assert.deepEqual(f.store.getGuest().completed, [opening, redirect]);
});

test("TC-198 fresh provider mismatch rejects identical user ID", async () => {
  let identity = accountIdentity();
  const f = await importFixture({ async resolveIdentity() { return identity; } });
  identity = accountIdentity(sitesAccount);
  assertImportRejected(await f.controller.importVerifiedProgress(f.review, [opening], true), "account-changed");
  assertImportEmpty(f);
  assert.deepEqual(f.store.getAccount(sitesAccount).completed, []);
});

test("TC-199 unknown network identity prevents import and invalidates review", async () => {
  let identity = accountIdentity();
  const f = await importFixture({ async resolveIdentity() { return identity; } });
  identity = unknownIdentity();
  assertImportRejected(await f.controller.importVerifiedProgress(f.review, [opening], true), "identity-unavailable");
  assert.equal(f.controller.getSnapshot().status, "offline");
  assert.equal(f.controller.getSnapshot().failure, "network");
  assertImportEmpty(f);
  identity = accountIdentity();
  await f.controller.refreshIdentity();
  assertImportRejected(await f.controller.importVerifiedProgress(f.review, [opening], true), "stale-review");
});

test("TC-200 invalid fresh identity is rejected explicitly", async () => {
  let identity = accountIdentity();
  const f = await importFixture({ async resolveIdentity() { return identity; } });
  identity = unknownIdentity("invalid");
  assertImportRejected(await f.controller.importVerifiedProgress(f.review, [opening], true), "identity-unavailable");
  assert.equal(f.controller.getSnapshot().status, "identity-unavailable");
  assertImportEmpty(f);
});

test("TC-201 resolver rejection prevents writes and permits a new review after recovery", async () => {
  let reject = false;
  const f = await importFixture({ async resolveIdentity() {
    if (reject) throw new Error("Network unavailable");
    return accountIdentity();
  } });
  reject = true;
  assertImportRejected(await f.controller.importVerifiedProgress(f.review, [opening], true), "identity-unavailable");
  assertImportEmpty(f);
  reject = false;
  await f.controller.refreshIdentity();
  const review = requireImportReview(f.controller, "guest");
  assert.equal((await f.controller.importVerifiedProgress(review, [opening], true)).ok, true);
});

test("TC-202 routine same-account revalidation preserves a review", async () => {
  const f = await importFixture();
  await f.controller.revalidateIdentity();
  assert.equal((await f.controller.importVerifiedProgress(f.review, [opening], true)).ok, true);
});

test("TC-203 skips acknowledged duplicates without requeueing", async () => {
  const f = await importFixture();
  f.store.reconcileAccount(accountA, [opening]);
  const review = requireImportReview(f.controller, "guest");
  assert.deepEqual(await f.controller.importVerifiedProgress(review, [opening, redirect], true),
    { ok: true, imported: [redirect], skipped: [opening], pending: true });
  assert.deepEqual(f.store.getAccount(accountA).pending, [redirect]);
});

test("TC-204 repeated import after reconciliation performs no storage write", async () => {
  const f = await importFixture();
  await f.controller.importVerifiedProgress(f.review, [opening], true);
  f.store.reconcileAccount(accountA, [opening]);
  const before = [...f.map];
  assert.deepEqual(await f.controller.importVerifiedProgress(f.review, [opening], true),
    { ok: true, imported: [], skipped: [opening], pending: false });
  assert.deepEqual([...f.map], before);
  assert.deepEqual(f.controller.getSnapshot().pending, []);
});

test("TC-205 source removal rejects the entire selection", async () => {
  const f = await importFixture();
  f.storage.setItem(TRAINING_STORAGE_KEYS.guest, JSON.stringify({ version: 2, completed: [opening], pending: [] }));
  const before = [...f.map];
  assertImportRejected(await f.controller.importVerifiedProgress(f.review, [opening, redirect], true), "source-changed");
  assert.deepEqual([...f.map], before);
  assertImportEmpty(f);
});

test("TC-206 malformed source remains untouched after rejected import", async () => {
  const f = await importFixture();
  f.storage.setItem(TRAINING_STORAGE_KEYS.guest, "broken-json");
  const before = [...f.map];
  assertImportRejected(await f.controller.importVerifiedProgress(f.review, [opening], true), "storage-error");
  assert.deepEqual([...f.map], before);
  assert.equal(f.controller.getSnapshot().status, "storage-error");
  assertImportEmpty(f);
});

test("TC-207 malformed destination remains untouched after rejected import", async () => {
  const f = await importFixture();
  const key = accountStorageKey(accountA);
  f.storage.setItem(key, "broken-json");
  const before = [...f.map];
  assertImportRejected(await f.controller.importVerifiedProgress(f.review, [opening], true), "storage-error");
  assert.deepEqual([...f.map], before);
  assert.deepEqual(f.calls, []);
});

test("TC-208 failed destination write preserves source and releases import lock", async () => {
  const map = new Map();
  let failWrites = true;
  const f = await importFixture({ storage: {
    getItem(key) { return map.get(key) ?? null; },
    setItem(key, value) {
      if (failWrites && key === accountStorageKey(accountA)) throw new Error("Quota exceeded");
      map.set(key, value);
    },
  } });
  const before = [...map];
  assertImportRejected(await f.controller.importVerifiedProgress(f.review, [opening], true), "storage-error");
  assert.deepEqual([...map], before);
  assertImportEmpty(f);
  failWrites = false;
  assert.equal((await f.controller.importVerifiedProgress(f.review, [opening], true)).ok, true);
});

test("TC-209 disposed controller rejects import without writes", async () => {
  const f = await importFixture();
  const before = [...f.map];
  f.abort.abort();
  assertImportRejected(await f.controller.importVerifiedProgress(f.review, [opening], true), "aborted");
  assert.deepEqual([...f.map], before);
});

test("TC-210 cancellation during verification preserves source without late notifications", { timeout: 3000 }, async () => {
  const d = importDeferredFixture();
  const f = await importFixture(d.options);
  const before = [...f.map];
  const task = f.controller.importVerifiedProgress(f.review, [opening], true);
  await d.started.promise;
  const notifications = f.snapshots.length;
  f.abort.abort();
  d.wait.resolve(accountIdentity());
  assertImportRejected(await task, "aborted");
  assert.deepEqual([...f.map], before);
  assert.equal(f.snapshots.length, notifications);
});

test("TC-211 overlapping import is rejected and lock is released", { timeout: 3000 }, async () => {
  const d = importDeferredFixture();
  const f = await importFixture(d.options);
  const task = f.controller.importVerifiedProgress(f.review, [opening], true);
  await d.started.promise;
  try {
    assertImportRejected(await f.controller.importVerifiedProgress(f.review, [redirect], true), "busy");
    assertImportEmpty(f);
  } finally { d.wait.resolve(accountIdentity()); await task; }
  assert.equal((await task).ok, true);
  assert.equal((await f.controller.importVerifiedProgress(f.review, [redirect], true)).ok, true);
  assert.deepEqual(f.store.getAccount(accountA).pending, [opening, redirect]);
});

test("TC-212 delayed verification cannot modify a newly established account", { timeout: 3000 }, async () => {
  const d = importDeferredFixture();
  const f = await importFixture(d.options);
  f.store.recordAccount(accountB, [claim]);
  const task = f.controller.importVerifiedProgress(f.review, [opening], true);
  await d.started.promise;
  d.setIdentity(accountIdentity(accountB));
  await f.controller.refreshIdentity();
  const before = [...f.map];
  const notifications = f.snapshots.length;
  d.wait.resolve(accountIdentity());
  assertImportRejected(await task, "stale-review");
  assert.deepEqual([...f.map], before);
  assert.equal(f.snapshots.length, notifications);
  assert.deepEqual(f.controller.getSnapshot().identity, accountIdentity(accountB));
});

test("TC-213 selection is captured before asynchronous verification", { timeout: 3000 }, async () => {
  const d = importDeferredFixture();
  const f = await importFixture(d.options);
  const selected = [opening];
  const task = f.controller.importVerifiedProgress(f.review, selected, true);
  await d.started.promise;
  selected[0] = redirect;
  d.wait.resolve(accountIdentity());
  assert.deepEqual(await task, { ok: true, imported: [opening], skipped: [], pending: true });
  assert.deepEqual(f.store.getAccount(accountA).pending, [opening]);
});

test("TC-214 completion acknowledged during import verification is not requeued", { timeout: 3000 }, async () => {
  const d = importDeferredFixture();
  const f = await importFixture(d.options);
  const task = f.controller.importVerifiedProgress(f.review, [opening, redirect], true);
  await d.started.promise;
  f.store.reconcileAccount(accountA, [opening]);
  d.wait.resolve(accountIdentity());
  assert.deepEqual(await task, { ok: true, imported: [redirect], skipped: [opening], pending: true });
  assert.deepEqual(f.store.getAccount(accountA).pending, [redirect]);
});

test("TC-215 imported records synchronize through the existing account queue", async () => {
  const f = await importFixture();
  await f.controller.importVerifiedProgress(f.review, [opening, redirect], true);
  assert.deepEqual(f.calls, []);
  await f.controller.synchronize();
  assert.deepEqual(queuePosts(f).map(call => call.id), [opening, redirect]);
  assert.ok(queuePosts(f).every(call => call.account.userId === accountA.userId));
  assert.deepEqual(f.store.getAccount(accountA).pending, []);
  assert.deepEqual(f.store.getGuest().completed, [opening, redirect]);
});

test("TC-216 journal recovery requires separate explicit account import", async () => {
  const f = fixture();
  const journal = new TrainingCompletionJournal(f.storage);
  const entry = journal.stage([opening]);
  await f.controller.initialize();
  assert.deepEqual(requireImportReview(f.controller, "unassigned").records, []);
  assert.equal(f.controller.recoverCompletion(entry.id).ok, true);
  await f.controller.synchronize();
  assert.deepEqual(queuePosts(f), []);
  assert.deepEqual(f.store.getAccount(accountA).completed, []);
  const review = requireImportReview(f.controller, "unassigned");
  assert.equal((await f.controller.importVerifiedProgress(review, [opening], true)).ok, true);
  await f.controller.synchronize();
  assert.deepEqual(queuePosts(f).map(call => call.id), [opening]);
  assert.deepEqual(f.store.getUnassigned().completed, [opening]);
  assert.deepEqual(f.controller.getRecoveryEntries(), []);
});
