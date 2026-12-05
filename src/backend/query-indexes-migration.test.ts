// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrateOpenBotDatabase } from "./openbot-database-schema";

// Failure modes: an upgrade loses or changes mailbox, delivery, thread, turn, summary, message, or
// provider-session rows; a partial migration survives a failure; a retry fails on an index left
// behind; a newer or incomplete history is modified.
const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

const INDEXES = {
  deliveries_message: ["message_id"],
  deliveries_recipient_created: ["recipient_agent_id", "created_at"],
  deliveries_created: ["created_at"],
  mailbox_messages_sender_created: ["sender_agent_id", "created_at"],
  thread_activities_thread_sequence: ["thread_id", "last_event_sequence"],
  turns_thread_status: ["thread_id", "status"],
  thread_summaries_thread_created: ["thread_id", "created_at"],
  thread_messages_ordinal: ["thread_id", "ordinal"],
  provider_sessions_active: ["created_at", "last_event_sequence"],
} as const;

const NO_INDEXES = Object.fromEntries(Object.keys(INDEXES).map((name) => [name, []]));

const SEEDED_TABLES = [
  "projection_threads",
  "projection_provider_sessions",
  "projection_turns",
  "projection_thread_messages",
  "projection_thread_activities",
  "projection_thread_summaries",
  "projection_mailbox_messages",
  "projection_deliveries",
] as const;

function databaseAt(version: number): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  db.exec(`CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
    CREATE TEMP TRIGGER stop_at_version BEFORE INSERT ON schema_migrations WHEN new.version > ${version}
    BEGIN SELECT RAISE(ABORT, 'fixture stop'); END;`);
  expect(() => migrateOpenBotDatabase(db)).toThrow(`migration to version ${version + 1} failed`);
  db.exec("DROP TRIGGER stop_at_version");
  return db;
}

/** Seeds rows in every table indexed by migration 57, using valid columns for `version`. */
function seedIndexedTables(db: DatabaseSync, version: number): void {
  db.exec(`
    INSERT INTO projection_threads (
      thread_id, agent_id, title, active_turn_id, created_at, updated_at, last_event_sequence
    ) VALUES (
      'thread-1', 'chief', 'Chief', 'turn-1', '2026-10-01T08:00:00.000Z', '2026-10-01T08:00:00.000Z', 1
    );
    INSERT INTO projection_provider_sessions (
      id, thread_id, provider, external_session_id, model, effort, state,
      created_at, updated_at, resume_cursor, last_event_sequence
    ) VALUES
      ('session-1', 'thread-1', 'codex', 'ext-1', 'gpt-5', 'medium', 'active',
        '2026-10-01T08:00:00.000Z', '2026-10-01T08:01:00.000Z', NULL, 2),
      ('session-2', 'thread-1', 'codex', 'ext-2', 'gpt-5', 'medium', 'inactive',
        '2026-10-01T07:00:00.000Z', '2026-10-01T07:30:00.000Z', NULL, 1);
    INSERT INTO projection_turns (
      turn_id, thread_id, provider_session_id, status, started_at, completed_at, last_event_sequence
    ) VALUES (
      'turn-1', 'thread-1', 'session-1', 'running', '2026-10-01T08:00:00.000Z', NULL, 3
    );
    ${
      version >= 40
        ? `INSERT INTO projection_thread_messages (
            thread_id, message_id, turn_id, author, status, item_type, created_at,
            ordinal, message_json, last_event_sequence, group_start, group_first, group_id, turn_rank
          ) VALUES (
            'thread-1', 'msg-1', 'turn-1', 'user', 'completed', NULL, '2026-10-01T08:00:01.000Z',
            0, '{"id":"msg-1","author":"user","text":"hello"}', 4,
            '2026-10-01T08:00:01.000Z', 0, 'turn:turn-1', 0
          );`
        : `INSERT INTO projection_thread_messages (
            thread_id, message_id, turn_id, author, status, item_type, created_at,
            ordinal, message_json, last_event_sequence
          ) VALUES (
            'thread-1', 'msg-1', 'turn-1', 'user', 'completed', NULL, '2026-10-01T08:00:01.000Z',
            0, '{"id":"msg-1","author":"user","text":"hello"}', 4
          );`
    }
    INSERT INTO projection_thread_activities (
      activity_id, thread_id, turn_id, activity_type, payload_json, created_at, last_event_sequence
    ) VALUES (
      'act-1', 'thread-1', 'turn-1', 'conversation.updated', '{}', '2026-10-01T08:00:01.000Z', 4
    );
    INSERT INTO projection_thread_summaries (
      summary_id, thread_id, through_message_id, summary_text, estimated_tokens, created_at, last_event_sequence
    ) VALUES (
      'sum-1', 'thread-1', 'msg-1', 'Summary text.', 12, '2026-10-01T08:05:00.000Z', 5
    );
    INSERT INTO projection_mailbox_messages (
      message_id, sender_kind, sender_agent_id, text, reply_to_message_id,
      created_at, message_json, last_event_sequence
    ) VALUES (
      'mail-1', 'agent', 'editor', 'Check this draft.', NULL,
      '2026-10-01T08:02:00.000Z', '{"id":"mail-1","text":"Check this draft."}', 6
    );
    INSERT INTO projection_deliveries (
      delivery_id, message_id, recipient_agent_id, status, turn_id, error,
      created_at, delivery_json, last_event_sequence
    ) VALUES (
      'deliv-1', 'mail-1', 'chief', 'queued', NULL, NULL,
      '2026-10-01T08:02:00.000Z', '{"id":"deliv-1","status":"queued"}', 6
    );
  `);
}

function contents(db: DatabaseSync) {
  return Object.fromEntries(
    SEEDED_TABLES.map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]),
  );
}

function indexColumns(db: DatabaseSync) {
  return Object.fromEntries(
    Object.keys(INDEXES).map((name) => [
      name,
      db
        .prepare("SELECT name FROM pragma_index_info(?) ORDER BY seqno")
        .all(name)
        .map((column) => column.name),
    ]),
  );
}

function expectHealthy(db: DatabaseSync): void {
  expect(db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()).toEqual({ version: 57 });
  expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
}

describe("query indexes migration", () => {
  it.each([8, 14, 48, 55, 56])("upgrades v%i and keeps every row", (version) => {
    const db = databaseAt(version);
    seedIndexedTables(db, version);
    const before = contents(db);
    migrateOpenBotDatabase(db);
    if (version >= 40) {
      expect(contents(db)).toEqual(before);
    } else {
      // Migrations 9-14 intentionally mark active sessions inactive, and migration 40 adds order
      // keys to thread messages; every other column and every row stays intact.
      const { projection_provider_sessions: sessionsBefore = [], ...otherBefore } = before;
      const { projection_provider_sessions: sessionsAfter = [], ...otherAfter } = contents(db);
      expect(otherAfter).toMatchObject(otherBefore);
      expect(sessionsAfter).toHaveLength(sessionsBefore.length);
      expect(sessionsAfter.map((row) => row.id)).toEqual(sessionsBefore.map((row) => row.id));
    }
    expect(indexColumns(db)).toEqual(INDEXES);
    expectHealthy(db);
  });

  it("rolls back the indexes and the marker after a failure, then retries", () => {
    const db = databaseAt(56);
    seedIndexedTables(db, 56);
    const before = contents(db);
    db.exec(`CREATE TEMP TRIGGER fail_marker BEFORE INSERT ON schema_migrations WHEN new.version = 57
      BEGIN SELECT RAISE(ABORT, 'late failure'); END;`);
    expect(() => migrateOpenBotDatabase(db)).toThrow("migration to version 57 failed");
    expect(indexColumns(db)).toEqual(NO_INDEXES);
    expect(contents(db)).toEqual(before);
    expect(db.prepare("SELECT version FROM schema_migrations WHERE version = 57").all()).toEqual([]);
    db.exec("DROP TRIGGER fail_marker");
    migrateOpenBotDatabase(db);
    expect(contents(db)).toEqual(before);
    expect(indexColumns(db)).toEqual(INDEXES);
    expectHealthy(db);
  });

  it("rolls back when an index name is taken, then retries", () => {
    const db = databaseAt(56);
    seedIndexedTables(db, 56);
    const before = contents(db);
    // The last index in V57_QUERY_INDEXES_SQL: every earlier index created in the same transaction
    // must roll back when SQLite rejects the duplicate name.
    db.exec("CREATE TABLE provider_sessions_active (conflict TEXT)");
    expect(() => migrateOpenBotDatabase(db)).toThrow("migration to version 57 failed");
    expect(db.prepare("SELECT version FROM schema_migrations WHERE version = 57").all()).toEqual([]);
    expect(indexColumns(db)).toEqual(NO_INDEXES);
    expect(contents(db)).toEqual(before);
    db.exec("DROP TABLE provider_sessions_active");
    migrateOpenBotDatabase(db);
    expect(contents(db)).toEqual(before);
    expect(indexColumns(db)).toEqual(INDEXES);
    expectHealthy(db);
  });

  it("rejects newer and incomplete migration histories before it adds the indexes", () => {
    const db = databaseAt(56);
    seedIndexedTables(db, 56);
    const before = contents(db);
    db.exec("INSERT INTO schema_migrations VALUES(58, 'now')");
    expect(() => migrateOpenBotDatabase(db)).toThrow("newer than this application supports");
    db.exec("DELETE FROM schema_migrations WHERE version = 58; DELETE FROM schema_migrations WHERE version = 20");
    expect(() => migrateOpenBotDatabase(db)).toThrow("missing version 20");
    expect(contents(db)).toEqual(before);
    expect(indexColumns(db)).toEqual(NO_INDEXES);
  });
});
