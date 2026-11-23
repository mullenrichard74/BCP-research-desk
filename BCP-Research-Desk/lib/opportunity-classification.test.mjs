import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  getOpportunityPublishingIssues,
  getOpportunitySaveIssues,
  noVerifiedNextStepStatement,
  opportunityClassifications,
} from "./opportunity-classification.ts";
import { getViewerData } from "./viewer-data.ts";

const sources = [
  {
    id: "source-1",
    title: "Procurement notice",
    url: "https://example.test/notice",
  },
];

function publishedOpportunity(classification = "PATHWAY") {
  const opportunity = {
    id: "opportunity-1",
    project: "Grid upgrade",
    company: "Duquesne Light",
    category: "Utilities",
    summary: "Supplier work is under review; availability is not confirmed.",
    classification,
    evidence: "Unknown",
    source: "source-1",
    limitations: "Availability and eligibility remain unverified.",
    next: noVerifiedNextStepStatement,
    publish: "Yes",
  };

  if (classification === "OPEN") {
    Object.assign(opportunity, {
      scope: "Substation construction supplier packages",
      activeAvailability: "Currently open",
      eligibility: "Qualified electrical contractors",
      responseInstructions: "Submit through the buyer procurement portal.",
      verified: "2026-01-15",
      reviewer: "Research reviewer",
      limitationsReviewed: "Yes",
      status: "Open for bids",
      evidence: "Confirmed",
    });
  }

  return opportunity;
}

describe("opportunity publishing validation", () => {
  it("accepts complete records in all six classifications", () => {
    for (const classification of opportunityClassifications) {
      assert.deepEqual(
        getOpportunitySaveIssues(publishedOpportunity(classification), sources),
        [],
        classification,
      );
    }
  });

  it("accepts Unknown evidence without presenting it as confirmed", () => {
    const opportunity = publishedOpportunity("HOLD");
    assert.equal(opportunity.evidence, "Unknown");
    assert.deepEqual(getOpportunityPublishingIssues(opportunity, sources), []);
  });

  it("requires a registered source ID or registered URL", () => {
    const opportunity = publishedOpportunity();
    assert.deepEqual(getOpportunityPublishingIssues(opportunity, sources), []);
    assert.deepEqual(
      getOpportunityPublishingIssues({ ...opportunity, source: sources[0].url }, sources),
      [],
    );
    assert.ok(
      getOpportunityPublishingIssues({ ...opportunity, source: "https://example.test/other" }, sources)
        .some((issue) => issue.includes("registered supporting source")),
    );
  });

  it("reports missing requirements for a direct API publish attempt", () => {
    const directApiPayload = {
      sources,
      opportunities: [{
        ...publishedOpportunity(),
        project: "Unknown",
        company: "",
        category: "Other",
        summary: " ",
        classification: "UNREVIEWED",
        evidence: "Unknownish",
        source: "unregistered-source",
        limitations: "Unknown",
        next: "Unknown",
      }],
    };
    const issues = directApiPayload.opportunities.flatMap((opportunity) =>
      getOpportunitySaveIssues(opportunity, directApiPayload.sources),
    );

    for (const requirement of [
      "project or company name",
      "industry / sector",
      "viewer-facing summary",
      "opportunity classification",
      "evidence status",
      "registered supporting source",
      "viewer-facing limitations",
      "viewer next step",
    ]) {
      assert.ok(issues.some((issue) => issue.includes(requirement)), requirement);
    }
  });

  it("allows incomplete private research leads to be saved", () => {
    assert.deepEqual(
      getOpportunitySaveIssues({
        id: "draft-1",
        classification: "HOLD",
        evidence: "Unknown",
        publish: "No",
      }, []),
      [],
    );
  });

  it("withholds incomplete existing records from Viewer Preview", () => {
    const eligible = publishedOpportunity();
    const incomplete = { ...publishedOpportunity(), id: "legacy-1", summary: "" };
    const privateRecord = { ...publishedOpportunity(), id: "private-1", publish: "No" };

    const result = getViewerData({
      opportunities: [eligible, incomplete, privateRecord],
      sources,
    });
    assert.equal(result.opportunities.length, 1);
    assert.equal(result.opportunities[0].project, eligible.project);
  });

  it("preserves legacy incomplete records without making them preview-eligible", () => {
    const legacy = { ...publishedOpportunity(), summary: "" };

    assert.deepEqual(getOpportunitySaveIssues(legacy, sources, legacy), []);
    assert.deepEqual(getViewerData({ opportunities: [legacy], sources }).opportunities, []);
  });

  it("returns only explicitly approved viewer fields", () => {
    const opportunity = {
      ...publishedOpportunity(),
      id: "internal-opportunity-id",
      contact: "INTERNAL-CONTACT",
      reviewer: "INTERNAL-REVIEWER",
      classificationReason: "INTERNAL-CLASSIFICATION-REASON",
      classificationHistory: [{ reason: "INTERNAL-HISTORY" }],
      responseInstructions: "INTERNAL-RESPONSE-INSTRUCTIONS",
      activeAvailability: "INTERNAL-AVAILABILITY",
      limitationsReviewed: "INTERNAL-LIMITATION-REVIEW",
      source: "confidential-source-id",
      status: "INTERNAL-STATUS",
    };
    const workspace = {
      opportunities: [opportunity],
      sources: [{
        id: "confidential-source-id",
        title: "CONFIDENTIAL-SOURCE-TITLE",
        url: "https://private.example.test/source",
        publisher: "CONFIDENTIAL-PUBLISHER",
        notes: "CONFIDENTIAL-SOURCE-NOTES",
      }],
      unanswered: [{ question: "INTERNAL-QUESTION" }],
      episodes: [{ script: "INTERNAL-SCRIPT" }],
      auditHistory: [{ reason: "INTERNAL-AUDIT-REASON", reviewerIdentity: "INTERNAL-AUDIT-IDENTITY" }],
    };
    const result = getViewerData(workspace);

    assert.deepEqual(Object.keys(result.opportunities[0]).sort(), [
      "category",
      "classification",
      "company",
      "evidence",
      "limitations",
      "next",
      "project",
      "summary",
    ]);
    for (const privateValue of [
      "internal-opportunity-id",
      "INTERNAL-CONTACT",
      "INTERNAL-REVIEWER",
      "INTERNAL-CLASSIFICATION-REASON",
      "INTERNAL-HISTORY",
      "INTERNAL-RESPONSE-INSTRUCTIONS",
      "INTERNAL-AVAILABILITY",
      "INTERNAL-LIMITATION-REVIEW",
      "confidential-source-id",
      "CONFIDENTIAL-SOURCE-TITLE",
      "https://private.example.test/source",
      "CONFIDENTIAL-PUBLISHER",
      "CONFIDENTIAL-SOURCE-NOTES",
      "INTERNAL-QUESTION",
      "INTERNAL-SCRIPT",
      "INTERNAL-AUDIT-REASON",
      "INTERNAL-AUDIT-IDENTITY",
      "INTERNAL-STATUS",
    ]) {
      assert.equal(JSON.stringify(result).includes(privateValue), false, privateValue);
    }
  });

  it("uses the meaningful company name when project is only a placeholder", () => {
    const opportunity = {
      ...publishedOpportunity(),
      project: "Unknown",
      company: "Duquesne Light",
    };
    const [viewerOpportunity] = getViewerData({ opportunities: [opportunity], sources }).opportunities;

    assert.equal(viewerOpportunity.project, undefined);
    assert.equal(viewerOpportunity.company, "Duquesne Light");
  });

  it("retains the stricter OPEN checks for private records", () => {
    const incompleteOpen = {
      ...publishedOpportunity("OPEN"),
      publish: "No",
      responseInstructions: "",
    };

    assert.ok(
      getOpportunitySaveIssues(incompleteOpen, sources)
        .some((issue) => issue.includes("OPEN requires:") && issue.includes("response instructions")),
    );
  });
});