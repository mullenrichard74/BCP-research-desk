import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

const migration = readFileSync(
  new URL("../drizzle/0001_minor_frog_thor.sql", import.meta.url),
  "utf8",
);

describe("classification audit migration", () => {
  it("preserves known legacy fields, leaves unknown fields unset, and is idempotent", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE workspace (id text PRIMARY KEY NOT NULL, data text NOT NULL)");
    const legacyData = {
      opportunities: [
        {
          id: "legacy-1",
          project: "Current project name",
          classificationHistory: [
            {
              from: "HOLD",
              to: "PATHWAY",
              changedAt: "2026-01-01T00:00:00.000Z",
              reviewer: "Manually entered reviewer",
              reason: "Preserved decision reason",
            },
            { to: "OPEN" },
          ],
        },
        {
          project: "No stable ID",
          classificationHistory: [{ from: "PIPELINE", to: "HISTORICAL" }],
        },
      ],
    };
    db.prepare("INSERT INTO workspace (id, data) VALUES (?, ?)")
      .run("desk", JSON.stringify(legacyData));

    db.exec(migration);
    db.exec(migration);

    const events = db.prepare(
      "SELECT * FROM classification_audit ORDER BY sequence_number",
    ).all();
    assert.equal(events.length, 2);
    assert.equal(events[0].event_id, "legacy:legacy-1:0");
    assert.equal(events[0].event_type, "legacy_import");
    assert.equal(events[0].opportunity_name, null);
    assert.equal(events[0].reviewer_identity, null);
    assert.equal(events[0].reviewer_name, "Manually entered reviewer");
    assert.equal(events[0].reason, "Preserved decision reason");
    assert.equal(events[0].event_timestamp, "2026-01-01T00:00:00.000Z");
    assert.equal(JSON.parse(events[1].legacy_payload).to, "OPEN");

    const saved = JSON.parse(db.prepare("SELECT data FROM workspace WHERE id = ?")
      .get("desk").data);
    assert.equal("classificationHistory" in saved.opportunities[0], false);
    assert.deepEqual(saved.opportunities[1].classificationHistory, [
      { from: "PIPELINE", to: "HISTORICAL" },
    ]);

    db.close();
  });

  it("enforces unique per-opportunity event sequence numbers", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE workspace (id text PRIMARY KEY NOT NULL, data text NOT NULL)");
    db.exec(migration);
    const insert = db.prepare(`INSERT INTO classification_audit (
      event_id, opportunity_id, event_type, sequence_number
    ) VALUES (?, ?, ?, ?)`);

    insert.run("audit:first", "opportunity-1", "created", 1);
    assert.throws(
      () => insert.run("audit:duplicate", "opportunity-1", "created", 1),
      /UNIQUE constraint failed/,
    );

    db.close();
  });

  it("keeps audit events when opportunity data is deleted and recreated", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE workspace (id text PRIMARY KEY NOT NULL, data text NOT NULL)");
    db.exec(migration);
    const insertEvent = db.prepare(`INSERT INTO classification_audit (
      event_id, opportunity_id, opportunity_name, previous_classification,
      new_classification, reviewer_identity, reason, event_timestamp,
      event_type, sequence_number
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

    insertEvent.run("audit:opportunity-1:1", "opportunity-1", "Grid project", null, "HOLD", "user-1", "Created", "2026-01-01T00:00:00Z", "created", 1);
    db.prepare("DELETE FROM workspace WHERE id = ?").run("desk");
    assert.equal(db.prepare("SELECT count(*) AS count FROM classification_audit").get().count, 1);

    db.prepare("INSERT INTO workspace (id, data) VALUES (?, ?)")
      .run("desk", JSON.stringify({ opportunities: [{ id: "opportunity-1" }] }));
    insertEvent.run("audit:opportunity-1:2", "opportunity-1", "Grid project", "HOLD", "PATHWAY", "user-1", "Recreated", "2026-02-01T00:00:00Z", "created", 2);

    assert.deepEqual(
      db.prepare("SELECT sequence_number FROM classification_audit ORDER BY sequence_number")
        .all().map((row) => row.sequence_number),
      [1, 2],
    );
    db.close();
  });

  it("rolls back a workspace write if the corresponding audit insert fails", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE workspace (id text PRIMARY KEY NOT NULL, data text NOT NULL)");
    db.prepare("INSERT INTO workspace (id, data) VALUES (?, ?)")
      .run("desk", JSON.stringify({ version: "before" }));
    db.exec(migration);
    const insertEvent = db.prepare(`INSERT INTO classification_audit (
      event_id, opportunity_id, event_type, sequence_number
    ) VALUES (?, ?, ?, ?)`);

    db.exec("BEGIN");
    db.prepare("UPDATE workspace SET data = ? WHERE id = ?")
      .run(JSON.stringify({ version: "after" }), "desk");
    insertEvent.run("audit:first", "opportunity-1", "created", 1);
    assert.throws(
      () => insertEvent.run("audit:duplicate", "opportunity-1", "created", 1),
      /UNIQUE constraint failed/,
    );
    db.exec("ROLLBACK");

    assert.deepEqual(
      JSON.parse(db.prepare("SELECT data FROM workspace WHERE id = ?").get("desk").data),
      { version: "before" },
    );
    assert.equal(db.prepare("SELECT count(*) AS count FROM classification_audit").get().count, 0);
    db.close();
  });

  it("preserves history when an existing event ID has mismatched payload data", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE workspace (id text PRIMARY KEY NOT NULL, data text NOT NULL)");
    const history = [{ from: "HOLD", to: "PATHWAY", reason: "Original reason" }];
    db.prepare("INSERT INTO workspace (id, data) VALUES (?, ?)")
      .run("desk", JSON.stringify({ opportunities: [{ id: "conflict-1", classificationHistory: history }] }));
    db.exec(`CREATE TABLE classification_audit (
      event_id text PRIMARY KEY NOT NULL,
      opportunity_id text NOT NULL,
      opportunity_name text,
      previous_classification text,
      new_classification text,
      reviewer_identity text,
      reviewer_name text,
      reason text,
      event_timestamp text,
      event_type text NOT NULL,
      sequence_number integer NOT NULL,
      legacy_payload text,
      UNIQUE(opportunity_id, sequence_number)
    )`);
    db.prepare(`INSERT INTO classification_audit (
      event_id, opportunity_id, previous_classification, new_classification,
      reason, event_type, sequence_number, legacy_payload
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      "legacy:conflict-1:0", "conflict-1", "WRONG", "PATHWAY",
      "Original reason", "legacy_import", 1, '{"to":"WRONG"}',
    );

    db.exec(migration);
    const saved = JSON.parse(db.prepare("SELECT data FROM workspace WHERE id = ?")
      .get("desk").data);
    assert.deepEqual(saved.opportunities[0].classificationHistory, history);

    db.close();
  });

  it("preserves history on sequence number conflicts and does not overwrite the record", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE workspace (id text PRIMARY KEY NOT NULL, data text NOT NULL)");
    const history = [{ to: "OPEN" }];
    db.prepare("INSERT INTO workspace (id, data) VALUES (?, ?)")
      .run("desk", JSON.stringify({ opportunities: [{ id: "sequence-1", classificationHistory: history }] }));
    db.exec(`CREATE TABLE classification_audit (
      event_id text PRIMARY KEY NOT NULL,
      opportunity_id text NOT NULL,
      opportunity_name text,
      previous_classification text,
      new_classification text,
      reviewer_identity text,
      reviewer_name text,
      reason text,
      event_timestamp text,
      event_type text NOT NULL,
      sequence_number integer NOT NULL,
      legacy_payload text,
      UNIQUE(opportunity_id, sequence_number)
    )`);
    db.prepare(`INSERT INTO classification_audit (
      event_id, opportunity_id, event_type, sequence_number, legacy_payload
    ) VALUES (?, ?, ?, ?, ?)`)
      .run("different-id", "sequence-1", "created", 1, '"UNRELATED"');
    db.exec(migration);

    const conflict = db.prepare(
      "SELECT event_id, sequence_number, legacy_payload FROM classification_audit WHERE opportunity_id = 'sequence-1'",
    ).all();
    assert.equal(conflict.length, 1);
    assert.equal(conflict.some((event) => event.event_id === "different-id"), true);

    const saved = JSON.parse(db.prepare("SELECT data FROM workspace WHERE id = ?")
      .get("desk").data);
    assert.deepEqual(saved.opportunities[0].classificationHistory, history);

    db.close();
  });

  it("preserves partial history until every entry has an exact audit match", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE workspace (id text PRIMARY KEY NOT NULL, data text NOT NULL)");
    const history = [
      { from: "HOLD", to: "PATHWAY", reason: "First" },
      { from: "PATHWAY", to: "OPEN", reason: "Second" },
    ];
    db.prepare("INSERT INTO workspace (id, data) VALUES (?, ?)")
      .run("desk", JSON.stringify({ opportunities: [{ id: "partial-1", classificationHistory: history }] }));
    db.exec(`CREATE TABLE classification_audit (
      event_id text PRIMARY KEY NOT NULL,
      opportunity_id text NOT NULL,
      opportunity_name text,
      previous_classification text,
      new_classification text,
      reviewer_identity text,
      reviewer_name text,
      reason text,
      event_timestamp text,
      event_type text NOT NULL,
      sequence_number integer NOT NULL,
      legacy_payload text,
      UNIQUE(opportunity_id, sequence_number)
    )`);
    db.prepare(`INSERT INTO classification_audit (
      event_id, opportunity_id, previous_classification, new_classification,
      reason, event_type, sequence_number, legacy_payload
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      "legacy:partial-1:0", "partial-1", "HOLD", "PATHWAY",
      "First", "legacy_import", 1, '{"from":"HOLD","to":"PATHWAY","reason":"First"}',
    );
    db.prepare(`INSERT INTO classification_audit (
      event_id, opportunity_id, previous_classification, new_classification,
      reason, event_type, sequence_number, legacy_payload
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      "legacy:partial-1:1", "partial-1", "PATHWAY", "OPEN",
      "Wrong reason", "legacy_import", 2, '{"from":"PATHWAY","to":"OPEN","reason":"Wrong reason"}',
    );
    db.exec(migration);

    let saved = JSON.parse(db.prepare("SELECT data FROM workspace WHERE id = ?")
      .get("desk").data);
    assert.deepEqual(saved.opportunities[0].classificationHistory, history);

    db.prepare(`UPDATE classification_audit
      SET reason = 'Second',
          legacy_payload = '{"from":"PATHWAY","to":"OPEN","reason":"Second"}'
      WHERE event_id = 'legacy:partial-1:1'`).run();
    db.exec(migration);

    saved = JSON.parse(db.prepare("SELECT data FROM workspace WHERE id = ?")
      .get("desk").data);
    assert.equal("classificationHistory" in saved.opportunities[0], false);
    db.close();
  });

  it("rolls back migration work when an audit insert aborts", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE workspace (id text PRIMARY KEY NOT NULL, data text NOT NULL)");
    const before = JSON.stringify({
      opportunities: [{ id: "rollback-1", classificationHistory: [{ to: "OPEN" }] }],
    });
    db.prepare("INSERT INTO workspace (id, data) VALUES (?, ?)")
      .run("desk", before);
    db.exec(`CREATE TABLE classification_audit (
      event_id text PRIMARY KEY NOT NULL,
      opportunity_id text NOT NULL,
      opportunity_name text,
      previous_classification text,
      new_classification text,
      reviewer_identity text,
      reviewer_name text,
      reason text,
      event_timestamp text,
      event_type text NOT NULL,
      sequence_number integer NOT NULL,
      legacy_payload text,
      UNIQUE(opportunity_id, sequence_number)
    );
    CREATE TRIGGER reject_legacy_audit
    BEFORE INSERT ON classification_audit
    WHEN NEW.event_type = 'legacy_import'
    BEGIN
      SELECT RAISE(ABORT, 'forced audit failure');
    END;`);

    db.exec("BEGIN");
    assert.throws(() => db.exec(migration), /forced audit failure/);
    db.exec("ROLLBACK");

    assert.equal(db.prepare("SELECT data FROM workspace WHERE id = ?").get("desk").data, before);
    assert.equal(db.prepare("SELECT count(*) FROM classification_audit").get()["count(*)"], 0);
    db.close();
  });
});