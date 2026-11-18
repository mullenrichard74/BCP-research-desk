import { getDb } from '../../../db';
import { workspace } from '../../../db/schema';
import { eq } from 'drizzle-orm';
import {
  getOpenClassificationIssues,
  getOpportunityClassification,
  isOpportunityClassification,
} from '../../../lib/opportunity-classification';

type OpportunityRecord = Record<string, unknown>;

export async function GET() { try {const rows=await getDb().select().from(workspace).where(eq(workspace.id,'desk'));return Response.json(rows[0]?JSON.parse(rows[0].data):null);}catch{return Response.json({error:'Unable to load saved workspace'},{status:500});} }
export async function PUT(request:Request) {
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
    const existingById = new Map(
      (savedData?.opportunities ?? []).map((opportunity) => [opportunity.id, opportunity]),
    );
    const classificationHistory: Record<string, unknown[]> = {};
    const opportunities: OpportunityRecord[] = [];

    for (const rawOpportunity of (data as { opportunities: unknown[] }).opportunities) {
      if (!rawOpportunity || typeof rawOpportunity !== 'object' || Array.isArray(rawOpportunity)) {
        return Response.json({error:'Invalid opportunity record'},{status:400});
      }

      const opportunity = rawOpportunity as OpportunityRecord;
      const id = typeof opportunity.id === 'string' ? opportunity.id : '';
      const hasClassification = opportunity.classification !== undefined;
      if (hasClassification && !isOpportunityClassification(opportunity.classification)) {
        return Response.json({error:'Invalid opportunity classification'},{status:400});
      }

      const nextClassification = getOpportunityClassification(opportunity.classification);
      if (nextClassification === 'OPEN') {
        const issues = getOpenClassificationIssues(opportunity);
        if (issues.length) {
          return Response.json(
            {error:`OPEN requires: ${issues.join(', ')}.`},
            {status:400},
          );
        }
      }

      const previous = existingById.get(id);
      const previousRawClassification = previous?.classification;
      const previousClassification = getOpportunityClassification(previousRawClassification);
      const classificationChanged = previous
        ? previousRawClassification !== undefined
          ? previousRawClassification !== nextClassification
          : nextClassification !== 'HOLD'
        : nextClassification !== 'HOLD';
      const history = Array.isArray(previous?.classificationHistory)
        ? [...previous.classificationHistory]
        : [];
      const persistedOpportunity = {...opportunity};

      if (classificationChanged) {
        const reviewer = typeof opportunity.reviewer === 'string' ? opportunity.reviewer.trim() : '';
        const reason = typeof opportunity.classificationReason === 'string'
          ? opportunity.classificationReason.trim()
          : '';
        if (!reviewer || !reason) {
          return Response.json(
            {error:'A reviewer and classification change reason are required to record this change.'},
            {status:400},
          );
        }
        history.push({
          from: previous
            ? typeof previousRawClassification === 'string'
              ? previousRawClassification
              : previousClassification
            : 'UNCLASSIFIED',
          to: nextClassification,
          changedAt: new Date().toISOString(),
          reviewer,
          reason,
        });
        persistedOpportunity.classificationReason = '';
      }

      persistedOpportunity.classificationHistory = history;
      if (id && classificationChanged) classificationHistory[id] = history;
      opportunities.push(persistedOpportunity);
    }

    const updatedData = {...data, opportunities};
    const serialized = JSON.stringify(updatedData);
    if (serialized.length > 2000000) {
      return Response.json({error:'Invalid workspace'},{status:400});
    }
    await db.insert(workspace).values({id:'desk',data:serialized}).onConflictDoUpdate({target:workspace.id,set:{data:serialized}});
    return Response.json({saved:true,classificationHistory});
  } catch {
    return Response.json({error:'Save failed'},{status:500});
  }
}
