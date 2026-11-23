import { getOpportunityClassification } from "./opportunity-classification.ts";

type OpportunityRecord = Record<string, unknown>;

export type ClassificationAuditEvent = {
  eventId: string;
  opportunityId: string;
  opportunityName: string;
  previousClassification: string | null;
  newClassification: string | null;
  reviewerIdentity: string;
  reviewerName: string | null;
  reason: string;
  eventTimestamp: string;
  eventType: "created" | "classification_changed" | "deleted";
  sequenceNumber: number;
  legacyPayload: null;
};

type BuildAuditEventsInput = {
  previousOpportunities: OpportunityRecord[];
  nextOpportunities: OpportunityRecord[];
  deletionReasons?: unknown;
  reviewerIdentity: string | null;
  eventTimestamp: string;
  nextSequences?: Map<string, number>;
};

type BuildAuditEventsResult =
  | { ok: true; events: ClassificationAuditEvent[] }
  | { ok: false; error: string };

function nameFor(opportunity: OpportunityRecord): string | undefined {
  const project = typeof opportunity.project === "string" ? opportunity.project.trim() : "";
  const company = typeof opportunity.company === "string" ? opportunity.company.trim() : "";
  const placeholders = ["-", "n/a", "none", "unknown", "untitled project"];
  if (project && !placeholders.includes(project.toLowerCase())) return project;
  if (company && !placeholders.includes(company.toLowerCase())) return company;
  return undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function mapById(opportunities: OpportunityRecord[]): Map<string, OpportunityRecord> | null {
  const records = new Map<string, OpportunityRecord>();
  for (const opportunity of opportunities) {
    const id = text(opportunity.id);
    if (!id || records.has(id)) return null;
    records.set(id, opportunity);
  }
  return records;
}

function reasonForDeletion(reasons: unknown, opportunityId: string): string | undefined {
  if (!reasons || typeof reasons !== "object" || Array.isArray(reasons)) return undefined;
  return text((reasons as Record<string, unknown>)[opportunityId]);
}

export function buildClassificationAuditEvents(
  input: BuildAuditEventsInput,
): BuildAuditEventsResult {
  const previous = mapById(input.previousOpportunities);
  const next = mapById(input.nextOpportunities);
  if (!previous || !next) return { ok: false, error: "Every opportunity must have a unique stable ID." };

  const changes: Array<{
    opportunity: OpportunityRecord;
    previousClassification: string | null;
    newClassification: string | null;
    reason: string | undefined;
    reviewerName: string | null;
    eventType: ClassificationAuditEvent["eventType"];
  }> = [];

  for (const [opportunityId, opportunity] of next) {
    const prior = previous.get(opportunityId);
    const classification = getOpportunityClassification(opportunity.classification);
    if (!prior) {
      changes.push({
        opportunity,
        previousClassification: null,
        newClassification: classification,
        reason: text(opportunity.classificationReason),
        reviewerName: text(opportunity.reviewer) ?? null,
        eventType: "created",
      });
      continue;
    }

    const previousRawClassification = prior.classification;
    const classificationChanged = previousRawClassification !== undefined
      ? previousRawClassification !== classification
      : classification !== "HOLD";
    if (classificationChanged) {
      changes.push({
        opportunity,
        previousClassification: typeof previousRawClassification === "string"
          ? previousRawClassification
          : null,
        newClassification: classification,
        reason: text(opportunity.classificationReason),
        reviewerName: text(opportunity.reviewer) ?? null,
        eventType: "classification_changed",
      });
    }
  }

  for (const [opportunityId, opportunity] of previous) {
    if (next.has(opportunityId)) continue;
    changes.push({
      opportunity,
      previousClassification: typeof opportunity.classification === "string"
        ? opportunity.classification
        : null,
      newClassification: null,
      reason: reasonForDeletion(input.deletionReasons, opportunityId),
      reviewerName: text(opportunity.reviewer) ?? null,
      eventType: "deleted",
    });
  }

  if (changes.length && !text(input.reviewerIdentity)) {
    return { ok: false, error: "A verified reviewer identity is required for audited changes." };
  }

  const events: ClassificationAuditEvent[] = [];
  const sequences = new Map(input.nextSequences ?? []);
  for (const change of changes) {
    const opportunityId = text(change.opportunity.id)!;
    const opportunityName = nameFor(change.opportunity);
    if (!opportunityName) {
      return { ok: false, error: "A project or company name is required before this audited change." };
    }
    if (!change.reason) {
      return { ok: false,
        error: change.eventType === "deleted"
          ? "A reason is required before deleting an opportunity."
          : "A reason is required for opportunity creation and classification changes.",
      };
    }
    if (change.eventType === "classification_changed" && !change.reviewerName) {
      return { ok: false, error: "A manually entered reviewer name is required for classification changes." };
    }

    const sequenceNumber = sequences.get(opportunityId) ?? 1;
    sequences.set(opportunityId, sequenceNumber + 1);
    events.push({
      eventId: `audit:${encodeURIComponent(opportunityId)}:${sequenceNumber}`,
      opportunityId,
      opportunityName,
      previousClassification: change.previousClassification,
      newClassification: change.newClassification,
      reviewerIdentity: text(input.reviewerIdentity)!,
      reviewerName: change.reviewerName,
      reason: change.reason,
      eventTimestamp: input.eventTimestamp,
      eventType: change.eventType,
      sequenceNumber,
      legacyPayload: null,
    });
  }

  return { ok: true, events };
}

export function stripAuditHistoryFromWorkspace(
  data: Record<string, unknown>,
  opportunities: OpportunityRecord[],
): Record<string, unknown> {
  const stored = { ...data };
  for (const key of ["auditHistory", "auditEvents", "classificationAudit", "deletionReasons"]) {
    delete stored[key];
  }
  stored.opportunities = opportunities.map((opportunity) => {
    const editable = { ...opportunity };
    delete editable.classificationHistory;
    return editable;
  });
  return stored;
}