import {
  getOpportunitySaveIssues,
  opportunityClassifications,
  opportunityEvidenceStatuses,
  opportunityIndustries,
} from "./opportunity-classification.ts";

const viewerStatuses = [
  "Research lead",
  "Verifying",
  "Open for bids",
  "Relationship building",
  "Awarded",
  "Closed",
] as const;

type OpportunityRecord = Record<string, unknown>;

export type ViewerOpportunity = {
  project?: string;
  company?: string;
  category: (typeof opportunityIndustries)[number];
  classification: (typeof opportunityClassifications)[number];
  evidence: (typeof opportunityEvidenceStatuses)[number];
  summary: string;
  scope?: string;
  eligibility?: string;
  deadline?: string;
  value?: string;
  verified?: string;
  next: string;
  limitations: string;
  status?: (typeof viewerStatuses)[number];
};

export type ViewerData = { opportunities: ViewerOpportunity[] };

function viewerText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text.length ? text : undefined;
}

function viewerName(value: unknown): string | undefined {
  const name = viewerText(value);
  if (!name) return undefined;
  return ["-", "n/a", "none", "unknown", "untitled project"].includes(name.toLowerCase())
    ? undefined
    : name;
}

function viewerDate(value: unknown): string | undefined {
  const date = viewerText(value);
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return undefined;
  const parsed = new Date(`${date}T00:00:00Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== date ||
    date > new Date().toISOString().slice(0, 10)
  ) {
    return undefined;
  }
  return date;
}

function projectOpportunity(opportunity: OpportunityRecord): ViewerOpportunity {
  const viewerOpportunity: ViewerOpportunity = {
    category: opportunity.category as ViewerOpportunity["category"],
    classification: opportunity.classification as ViewerOpportunity["classification"],
    evidence: opportunity.evidence as ViewerOpportunity["evidence"],
    summary: viewerText(opportunity.summary)!,
    next: viewerText(opportunity.next)!,
    limitations: viewerText(opportunity.limitations)!,
  };

  const project = viewerName(opportunity.project);
  const company = viewerName(opportunity.company);
  const scope = viewerText(opportunity.scope);
  const eligibility = viewerText(opportunity.eligibility);
  const deadline = viewerText(opportunity.deadline);
  const value = viewerText(opportunity.value);
  const verified = viewerDate(opportunity.verified);
  const status = viewerStatuses.find((candidate) => candidate === opportunity.status);

  if (project) viewerOpportunity.project = project;
  if (company) viewerOpportunity.company = company;
  if (scope) viewerOpportunity.scope = scope;
  if (eligibility) viewerOpportunity.eligibility = eligibility;
  if (deadline) viewerOpportunity.deadline = deadline;
  if (value) viewerOpportunity.value = value;
  if (verified) viewerOpportunity.verified = verified;
  if (status) viewerOpportunity.status = status;

  return viewerOpportunity;
}

export function getViewerData(workspace: unknown): ViewerData {
  if (!workspace || typeof workspace !== "object" || Array.isArray(workspace)) {
    return { opportunities: [] };
  }

  const data = workspace as { opportunities?: unknown; sources?: unknown };
  const sources = data.sources;
  const opportunities = Array.isArray(data.opportunities)
    ? data.opportunities.filter(
        (opportunity): opportunity is OpportunityRecord =>
          !!opportunity && typeof opportunity === "object" && !Array.isArray(opportunity),
      )
    : [];

  return {
    opportunities: opportunities
      .filter((opportunity) => getOpportunitySaveIssues(opportunity, sources).length === 0)
      .filter((opportunity) => opportunity.publish === "Yes")
      .map(projectOpportunity),
  };
}