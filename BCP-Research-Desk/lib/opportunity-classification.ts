export const opportunityClassifications = [
  "OPEN",
  "PATHWAY",
  "PIPELINE",
  "HISTORICAL",
  "HOLD",
  "STALE WATCH",
] as const;

export type OpportunityClassification =
  (typeof opportunityClassifications)[number];

export const legacyOpportunityClassification: OpportunityClassification =
  "HOLD";

export const opportunityClassificationDescriptions: Record<
  OpportunityClassification,
  string
> = {
  OPEN: "Currently actionable and supported by verified evidence.",
  PATHWAY: "Verified access to a buyer, supplier network, or procurement system; no confirmed open contract.",
  PIPELINE: "A future or developing project with potential opportunities not yet confirmed open.",
  HISTORICAL: "A completed or previously awarded opportunity.",
  HOLD: "Information is insufficient or conflicting; further verification is needed.",
  "STALE WATCH": "Previously identified information that needs an updated status check.",
};

type OpportunityRecord = Record<string, unknown>;

function hasValue(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

export function getOpportunityClassification(
  value: unknown,
): OpportunityClassification {
  return isOpportunityClassification(value)
    ? value
    : legacyOpportunityClassification;
}

export function isOpportunityClassification(
  value: unknown,
): value is OpportunityClassification {
  return opportunityClassifications.some((classification) => classification === value);
}

export function getOpenClassificationIssues(
  opportunity: OpportunityRecord,
): string[] {
  const issues: string[] = [];

  if (!hasValue(opportunity.company)) issues.push("verified buyer");
  if (!hasValue(opportunity.scope)) issues.push("verified scope");
  if (!hasValue(opportunity.source)) issues.push("source");
  if (
    opportunity.activeAvailability !== "Currently open" &&
    opportunity.activeAvailability !== "Rolling intake"
  ) {
    issues.push("active availability");
  }
  if (!hasValue(opportunity.eligibility)) issues.push("eligibility");
  if (!hasValue(opportunity.responseInstructions)) {
    issues.push("response instructions");
  }
  const verificationDate = typeof opportunity.verified === "string"
    ? opportunity.verified.trim()
    : "";
  const parsedVerificationDate = new Date(`${verificationDate}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(verificationDate) ||
    Number.isNaN(parsedVerificationDate.getTime()) ||
    parsedVerificationDate.toISOString().slice(0, 10) !== verificationDate ||
    verificationDate > new Date().toISOString().slice(0, 10)
  ) {
    issues.push("verification date (YYYY-MM-DD, not in the future)");
  }
  if (!hasValue(opportunity.reviewer)) issues.push("reviewer");
  if (opportunity.limitationsReviewed !== "Yes") {
    issues.push("limitations review");
  }
  if (opportunity.status !== "Open for bids") {
    issues.push("Open for bids status");
  }
  if (opportunity.evidence !== "Confirmed") {
    issues.push("Confirmed evidence");
  }

  return issues;
}
