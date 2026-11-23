import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildClassificationAuditEvents,
  stripAuditHistoryFromWorkspace,
} from "./classification-audit.ts";

const identity = "authenticated-user-123";
const timestamp = "2026-11-22T12:00:00.000Z";
const existing = {
  id: "opportunity-1",
  project: "Grid project",
  company: "Buyer",
  classification: "HOLD",
  reviewer: "Manually entered name",
};

describe("classification audit events", () => {
  it("records creation with an authenticated identity and manual name separately", () => {
    const result = buildClassificationAuditEvents({
      previousOpportunities: [],
      nextOpportunities: [{
        ...existing,
        classificationReason: "Initial research lead",
      }],
      reviewerIdentity: identity,
      eventTimestamp: timestamp,
    });

    assert.equal(result.events.length, 1);
    assert.deepEqual(result.events[0], {
      eventId: "audit:opportunity-1:1",
      opportunityId: "opportunity-1",
      opportunityName: "Grid project",
      previousClassification: null,
      newClassification: "HOLD",
      reviewerIdentity: identity,
      reviewerName: "Manually entered name",
      reason: "Initial research lead",
      eventTimestamp: timestamp,
      eventType: "created",
      sequenceNumber: 1,
      legacyPayload: null,
    });
  });

  it("records classification changes and requires authenticated and entered reviewer values", () => {
    const result = buildClassificationAuditEvents({
      previousOpportunities: [existing],
      nextOpportunities: [{
        ...existing,
        classification: "PATHWAY",
        classificationReason: "Verified network access",
      }],
      reviewerIdentity: identity,
      eventTimestamp: timestamp,
    });

    assert.equal(result.events[0].eventType, "classification_changed");
    assert.equal(result.events[0].previousClassification, "HOLD");
    assert.equal(result.events[0].newClassification, "PATHWAY");
    assert.equal(result.events[0].reviewerIdentity, identity);
    assert.equal(result.events[0].reviewerName, "Manually entered name");
    assert.match(buildClassificationAuditEvents({
      previousOpportunities: [existing],
      nextOpportunities: [{ ...existing, classification: "PATHWAY", classificationReason: "Reason" }],
      reviewerIdentity: null,
      eventTimestamp: timestamp,
    }).error, /verified reviewer identity/);
  });

  it("records deletion without deleting the prior audit trail", () => {
    const result = buildClassificationAuditEvents({
      previousOpportunities: [existing],
      nextOpportunities: [],
      deletionReasons: { "opportunity-1": "Lead was entered in error" },
      reviewerIdentity: identity,
      eventTimestamp: timestamp,
      nextSequences: new Map([["opportunity-1", 4]]),
    });

    assert.equal(result.events[0].eventType, "deleted");
    assert.equal(result.events[0].previousClassification, "HOLD");
    assert.equal(result.events[0].newClassification, null);
    assert.equal(result.events[0].sequenceNumber, 4);
    assert.equal(result.events[0].eventId, "audit:opportunity-1:4");
  });

  it("prevents duplicate sequence IDs on retried transitions", () => {
    const input = {
      previousOpportunities: [existing],
      nextOpportunities: [{
        ...existing,
        classification: "PATHWAY",
        classificationReason: "Verified network access",
      }],
      reviewerIdentity: identity,
      eventTimestamp: timestamp,
      nextSequences: new Map([["opportunity-1", 2]]),
    };

    assert.equal(
      buildClassificationAuditEvents(input).events[0].eventId,
      buildClassificationAuditEvents(input).events[0].eventId,
    );
    assert.deepEqual(buildClassificationAuditEvents({
      ...input,
      previousOpportunities: input.nextOpportunities,
    }).events, []);
  });

  it("ignores client-supplied audit history in workspace saves", () => {
    const data = {
      auditHistory: [{ eventId: "forged" }],
      auditEvents: [{ eventId: "forged" }],
      classificationAudit: [{ eventId: "forged" }],
      deletionReasons: { "opportunity-1": "not persistent" },
      opportunities: [{ ...existing, classificationHistory: [{ reason: "forged" }] }],
      sources: [],
    };

    assert.deepEqual(stripAuditHistoryFromWorkspace(data, data.opportunities), {
      opportunities: [{ ...existing }],
      sources: [],
    });
  });
});