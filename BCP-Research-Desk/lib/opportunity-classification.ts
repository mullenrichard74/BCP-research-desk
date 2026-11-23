export const opportunityClassifications = [
  "OPEN",
  "PATHWAY",
  "PIPELINE",
  "HISTORICAL",
  "HOLD",
  "STALE WATCH",
] as const;

export const opportunityEvidenceStatuses = [
  "Confirmed",
  "Inferred",
  "Unknown",
] as const;

export const opportunityIndustries = [
  "Utilities",
  "Infrastructure",
  "Procurement",
  "Ownership",
  "Capital flows",
  "Supplier networks",
] as const;

export const noVerifiedNextStepStatement = "No next step is verified.";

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
type SourceRecord = Record<string, unknown>;

function hasValue(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function hasMeaningfulText(value: unknown): boolean {
  if (!hasValue(value)) return false;
  const normalized = (value as string).trim().toLowerCase();
  return ![
    "-",
    "n/a",
    "none",
    "not yet established",
    "not yet verified",
    "tbd",
    "to be determined",
    "unknown",
    "untitled project",
  ].includes(normalized);
}

function hasRegisteredSource(value: unknown, sources: unknown): boolean {
  if (!hasValue(value) || !Array.isArray(sources)) return false;
  const reference = (value as string).trim();
  return sources.some((source: unknown) => {
    if (!source || typeof source !== "object" || Array.isArray(source)) return false;
    const record = source as SourceRecord;
    if (!hasValue(record.id) || !hasMeaningfulText(record.title)) return false;
    return record.id === reference || (hasValue(record.url) && record.url === reference);
  });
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

export function getOpportunityPublishingIssues(
  opportunity: OpportunityRecord,
  sources: unknown,
): string[] {
  const issues: string[] = [];

  if (!hasMeaningfulText(opportunity.project) && !hasMeaningfulText(opportunity.company)) {
    issues.push("a meaningful project or company name");
  }
  if (!opportunityIndustries.some((industry) => industry === opportunity.category)) {
    issues.push("a valid industry / sector");
  }
  if (!hasMeaningfulText(opportunity.summary)) issues.push("a viewer-facing summary");
  if (!isOpportunityClassification(opportunity.classification)) {
    issues.push("a valid opportunity classification");
  }
  if (!opportunityEvidenceStatuses.some((status) => status === opportunity.evidence)) {
    issues.push("a valid evidence status (Confirmed, Inferred, or Unknown)");
  }
  if (!hasRegisteredSource(opportunity.source, sources)) {
    issues.push("a registered supporting source (source ID or registered URL)");
  }
  if (!hasMeaningfulText(opportunity.limitations)) {
    issues.push("viewer-facing limitations, including what remains unknown");
  }
  if (
    !hasMeaningfulText(opportunity.next) &&
    opportunity.next !== noVerifiedNextStepStatement
  ) {
    issues.push(`a viewer next step or the exact statement "${noVerifiedNextStepStatement}"`);
  }
  if (opportunity.publish !== "Yes") issues.push("explicit publication approval (Yes)");

  return issues;
}

export function getOpportunitySaveIssues(
  opportunity: OpportunityRecord,
  sources: unknown,
  previous?: OpportunityRecord,
): string[] {
  const issues: string[] = [];

  if (
    opportunity.classification !== undefined &&
    !isOpportunityClassification(opportunity.classification)
  ) {
    issues.push("Invalid opportunity classification");
  }
  if (
    opportunity.publish !== undefined &&
    opportunity.publish !== "Yes" &&
    opportunity.publish !== "No"
  ) {
    issues.push("Publication approval must be Yes or No");
  }

  if (getOpportunityClassification(opportunity.classification) === "OPEN") {
    const openIssues = getOpenClassificationIssues(opportunity);
    if (openIssues.length) issues.push(`OPEN requires: ${openIssues.join(", ")}`);
  }

  if (opportunity.publish === "Yes") {
    issues.push(...getOpportunityPublishingIssues(opportunity, sources));
  }

  const legacyPublicationIssues = previous?.publish === "Yes" &&
    getOpportunityClassification(opportunity.classification) !== "OPEN"
    ? getOpportunityPublishingIssues(opportunity, sources)
    : [];

  return issues.filter((issue) => !legacyPublicationIssues.includes(issue));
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
