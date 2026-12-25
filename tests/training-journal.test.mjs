
import test from "node:test";
import assert from "node:assert/strict";

import {
  TrainingCompletionJournal,
  TRAINING_JOURNAL_KEY,
} from "../dist-lib/client/training-journal.js";

// ============================================================
// Test fixtures
// ============================================================

const opening = "lesson:opening";
const redirect = "lesson:redirect";

function fixture() {
  const map = new Map();

  const storage = {
    getItem(key) {
      return map.get(key) ?? null;
    },

    setItem(key, value) {
      map.set(key, value);
    },
  };

  return {
    map,
    storage,
    journal: new TrainingCompletionJournal(storage),
  };
}

// ============================================================
// Recovery journal — TJ-001 to TJ-012
// ============================================================

test("TJ-001 missing journal starts with empty entries", () => {
  const f = fixture();

  assert.deepEqual(f.journal.getEntries(), []);
  assert.equal(f.map.size, 0);
});

test("TJ-002 stages and persists a completion", () => {
  const f = fixture();

  const entry = f.journal.stage([opening]);

  assert.equal(typeof entry.id, "string");
  assert.ok(entry.id.length > 0);

  assert.deepEqual(entry.items, [opening]);

  assert.deepEqual(
    f.journal.getEntries(),
    [entry],
  );

  assert.deepEqual(
    JSON.parse(
      f.storage.getItem(TRAINING_JOURNAL_KEY),
    ),
    {
      version: 1,
      entries: [entry],
    },
  );
});

test("TJ-003 restores journal entries across instances", () => {
  const f = fixture();

  const entry = f.journal.stage([opening]);

  const restored =
    new TrainingCompletionJournal(f.storage);

  assert.deepEqual(
    restored.getEntries(),
    [entry],
  );
});

test("TJ-004 normalizes IDs and protects stored entries from external mutation", () => {
  const f = fixture();

  const entry = f.journal.stage([
    redirect,
    opening,
    opening,
  ]);

  assert.deepEqual(
    entry.items,
    [opening, redirect],
  );

  entry.items.push("lesson:claim");

  const entries = f.journal.getEntries();

  entries[0].items.length = 0;

  assert.deepEqual(
    f.journal.getEntries()[0].items,
    [opening, redirect],
  );
});

test("TJ-005 preserves daily and puzzle identifiers together", () => {
  const f = fixture();

  const ids = [
    "puzzle:safe-destination",
    "daily:2026-11-30",
  ];

  f.journal.stage(ids);

  const entries = f.journal.getEntries();

  assert.equal(entries.length, 1);

  assert.deepEqual(
    entries[0].items,
    [...ids].sort(),
  );
});

test("TJ-006 creates independent entries even for repeated completions", () => {
  const f = fixture();

  const first = f.journal.stage([opening]);
  const second = f.journal.stage([redirect]);
  const third = f.journal.stage([opening]);

  assert.equal(
    new Set([
      first.id,
      second.id,
      third.id,
    ]).size,
    3,
  );

  assert.deepEqual(
    f.journal.getEntries(),
    [first, second, third],
  );
});

test("TJ-007 clears only the selected journal entry", () => {
  const f = fixture();

  const first = f.journal.stage([opening]);
  const second = f.journal.stage([redirect]);

  f.journal.clear(first.id);

  assert.deepEqual(
    f.journal.getEntries(),
    [second],
  );

  f.journal.clear(second.id);

  assert.deepEqual(
    f.journal.getEntries(),
    [],
  );
});

test("TJ-008 clearing a nonexistent entry does not rewrite storage", () => {
  const f = fixture();

  const entry = f.journal.stage([opening]);

  let writes = 0;

  const journal =
    new TrainingCompletionJournal({
      getItem(key) {
        return f.storage.getItem(key);
      },

      setItem(key, value) {
        writes++;
        f.storage.setItem(key, value);
      },
    });

  journal.clear("nonexistent-entry");

  assert.equal(writes, 0);

  assert.deepEqual(
    journal.getEntries(),
    [entry],
  );
});

test("TJ-009 rejects invalid completion IDs without modifying storage", () => {
  const f = fixture();

  const existing = f.journal.stage([opening]);

  for (const ids of [
    [],
    [""],
    [" "],
    [null],
    [123],
    ["../invalid"],
    ["a".repeat(81)],
    [redirect, ""],
  ]) {
    assert.throws(() =>
      f.journal.stage(ids),
    );
  }

  assert.deepEqual(
    f.journal.getEntries(),
    [existing],
  );
});

test("TJ-010 rejects malformed journals without overwriting original data", () => {
  const f = fixture();

  const malformed = [
    "{broken-json",
    "null",
    "[]",

    JSON.stringify({
      version: 2,
      entries: [],
    }),

    JSON.stringify({
      version: 1,
      entries: null,
    }),

    JSON.stringify({
      version: 1,
      entries: [
        {
          id: "",
          items: [opening],
        },
      ],
    }),

    JSON.stringify({
      version: 1,
      entries: [
        {
          id: "entry-a",
          items: [],
        },
      ],
    }),

    JSON.stringify({
      version: 1,
      entries: [
        {
          id: "entry-a",
          items: ["../invalid"],
        },
      ],
    }),

    JSON.stringify({
      version: 1,
      entries: [
        {
          id: "duplicate",
          items: [opening],
        },
        {
          id: "duplicate",
          items: [redirect],
        },
      ],
    }),
  ];

  for (const raw of malformed) {
    f.storage.setItem(
      TRAINING_JOURNAL_KEY,
      raw,
    );

    assert.throws(() =>
      f.journal.getEntries(),
    );

    assert.throws(() =>
      f.journal.stage([opening]),
    );

    assert.throws(() =>
      f.journal.clear("entry-a"),
    );

    assert.equal(
      f.storage.getItem(TRAINING_JOURNAL_KEY),
      raw,
    );
  }
});

test("TJ-011 initial journal write failure propagates without false success", () => {
  const f = fixture();

  const existing = f.journal.stage([opening]);

  const journal =
    new TrainingCompletionJournal({
      getItem(key) {
        return f.storage.getItem(key);
      },

      setItem() {
        throw new Error("Storage quota exceeded");
      },
    });

  assert.throws(
    () => journal.stage([redirect]),
    /Storage quota exceeded/,
  );

  assert.deepEqual(
    f.journal.getEntries(),
    [existing],
  );
});

test("TJ-012 failed cleanup preserves the original journal entry", () => {
  const f = fixture();

  const entry = f.journal.stage([opening]);

  const journal =
    new TrainingCompletionJournal({
      getItem(key) {
        return f.storage.getItem(key);
      },

      setItem() {
        throw new Error("Cleanup write failed");
      },
    });

  assert.throws(
    () => journal.clear(entry.id),
    /Cleanup write failed/,
  );

  assert.deepEqual(
    f.journal.getEntries(),
    [entry],
  );
});
