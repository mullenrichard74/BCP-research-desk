import { getDb } from '../../../db';
import { classificationAudit, workspace } from '../../../db/schema';
import type { BatchItem } from 'drizzle-orm/batch';
import { asc, eq } from 'drizzle-orm';
import { getVerifiedAccessSubject } from '../../../lib/cloudflare-access-runtime';
import {
  buildClassificationAuditEvents,
  stripAuditHistoryFromWorkspace,
} from '../../../lib/classification-audit';
import {
  getOpportunityClassification,
  getOpportunitySaveIssues,
} from '../../../lib/opportunity-classification';

type OpportunityRecord = Record<string, unknown>;

const privateResponseHeaders = { 'Cache-Control': 'private, no-store, max-age=0' };

export async function GET(request: Request) {
  if (!await getVerifiedAccessSubject(request, { diagnosticLogging: true })) {
    return Response.json({ error: 'Authentication required' }, { status: 401, headers: privateResponseHeaders });
  }
  try {
    const db = getDb();
    const rows = await db.select().from(workspace).where(eq(workspace.id, 'desk'));
    if (!rows[0]) return Response.json(null, { headers: privateResponseHeaders });
    const auditHistory = await db.select().from(classificationAudit).orderBy(
      asc(classificationAudit.opportunityId),
      asc(classificationAudit.sequenceNumber),
    );
    return Response.json(
      { ...JSON.parse(rows[0].data), auditHistory },
      { headers: privateResponseHeaders },
    );
  } catch {
    return Response.json(
      { error: 'Unable to load saved workspace' },
      { status: 500, headers: privateResponseHeaders },
    );
  }
}

export async function PUT(request:Request) {
  const reviewerIdentity = await getVerifiedAccessSubject(request, { diagnosticLogging: true });
  if (!reviewerIdentity) {
    return Response.json({ error: 'Authentication required' }, { status: 401, headers: privateResponseHeaders });
  }
  try {
    const data: unknown = await request.json();
    if (
      !data ||
      typeof data !== 'object' ||
      !Array.isArray((data as { opportunities?: unknown }).opportunities) ||
      JSON.stringify(data).length > 2000000
    ) {
      return Response.json({error:'Invalid workspace'},{status:400});
    }

    const db = getDb();
    const savedRows = await db.select().from(workspace).where(eq(workspace.id,'desk'));
    const savedData = savedRows[0] ? JSON.parse(savedRows[0].data) as { opportunities?: OpportunityRecord[] } : null;
    const auditRows = await db.select().from(classificationAudit);
    const existingById = new Map(
      (savedData?.opportunities ?? []).map((opportunity) => [opportunity.id, opportunity]),
    );
    const nextSequences = new Map<string, number>();
    for (const event of auditRows) {
      nextSequences.set(
        event.opportunityId,
        Math.max(nextSequences.get(event.opportunityId) ?? 1, event.sequenceNumber + 1),
      );
    }
    const opportunities: OpportunityRecord[] = [];

    for (const rawOpportunity of (data as { opportunities: unknown[] }).opportunities) {
      if (!rawOpportunity || typeof rawOpportunity !== 'object' || Array.isArray(rawOpportunity)) {
        return Response.json({error:'Invalid opportunity record'},{status:400});
      }

      const opportunity = rawOpportunity as OpportunityRecord;
      const id = typeof opportunity.id === 'string' ? opportunity.id : '';
      const previous = existingById.get(id);
      const sources = (data as { sources?: unknown }).sources;
      const blockingIssues = getOpportunitySaveIssues(opportunity, sources, previous);
      const nextClassification = getOpportunityClassification(opportunity.classification);
      if (blockingIssues.length) {
        const recordName = typeof opportunity.project === 'string' && opportunity.project.trim()
          ? opportunity.project.trim()
          : typeof opportunity.company === 'string' && opportunity.company.trim()
            ? opportunity.company.trim()
            : id || 'Opportunity';
        return Response.json(
          {error:`${recordName} cannot be saved: ${blockingIssues.join('; ')}.`},
          {status:400},
        );
      }
      const persistedOpportunity = {...opportunity};
      delete persistedOpportunity.classificationHistory;
      persistedOpportunity.classification = nextClassification;
      opportunities.push(persistedOpportunity);
    }

    const auditResult = buildClassificationAuditEvents({
      previousOpportunities: savedData?.opportunities ?? [],
      nextOpportunities: opportunities,
      deletionReasons: (data as Record<string, unknown>).deletionReasons,
      reviewerIdentity,
      eventTimestamp: new Date().toISOString(),
      nextSequences,
    });
    if (!auditResult.ok) {
      const status = auditResult.error.startsWith('A verified reviewer identity') ? 401 : 400;
      return Response.json({error:auditResult.error},{status,headers:privateResponseHeaders});
    }

    const auditedOpportunityIds = new Set(
      auditResult.events
        .filter((event) => event.eventType !== 'deleted')
        .map((event) => event.opportunityId),
    );
    for (const opportunity of opportunities) {
      if (auditedOpportunityIds.has(String(opportunity.id))) {
        opportunity.classificationReason = '';
      }
    }

    const updatedData = stripAuditHistoryFromWorkspace(data as Record<string, unknown>, opportunities);
    const serialized = JSON.stringify(updatedData);
    if (serialized.length > 2000000) {
      return Response.json({error:'Invalid workspace'},{status:400});
    }
    const statements: [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]] = [
      db.insert(workspace).values({id:'desk',data:serialized}).onConflictDoUpdate({target:workspace.id,set:{data:serialized}}),
    ];
    for (const event of auditResult.events) {
      statements.push(db.insert(classificationAudit).values(event));
    }
    await db.batch(statements);
    return Response.json({saved:true},{headers:privateResponseHeaders});
  } catch (error) {
    const message = error instanceof Error ? error.message.toLowerCase() : '';
    const isAuditConflict = message.includes('unique constraint failed') && message.includes('classification_audit');
    return Response.json(
      {error:isAuditConflict?'Workspace changed concurrently. Reload and retry.':'Save failed'},
      {status:isAuditConflict?409:500,headers:privateResponseHeaders},
    );
  }
}
