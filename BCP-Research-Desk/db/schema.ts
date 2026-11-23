import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
export const workspace = sqliteTable('workspace', { id: text('id').primaryKey(), data: text('data').notNull() });
export const classificationAudit = sqliteTable('classification_audit', {
	eventId: text('event_id').primaryKey(),
	opportunityId: text('opportunity_id').notNull(),
	opportunityName: text('opportunity_name'),
	previousClassification: text('previous_classification'),
	newClassification: text('new_classification'),
	reviewerIdentity: text('reviewer_identity'),
	reviewerName: text('reviewer_name'),
	reason: text('reason'),
	eventTimestamp: text('event_timestamp'),
	eventType: text('event_type').notNull(),
	sequenceNumber: integer('sequence_number').notNull(),
	legacyPayload: text('legacy_payload'),
}, (table) => [
	uniqueIndex('classification_audit_opportunity_sequence').on(table.opportunityId, table.sequenceNumber),
	index('classification_audit_timestamp').on(table.eventTimestamp),
]);
