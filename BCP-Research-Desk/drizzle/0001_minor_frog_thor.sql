CREATE TABLE IF NOT EXISTS `classification_audit` (
	`event_id` text PRIMARY KEY NOT NULL,
	`opportunity_id` text NOT NULL,
	`opportunity_name` text,
	`previous_classification` text,
	`new_classification` text,
	`reviewer_identity` text,
	`reviewer_name` text,
	`reason` text,
	`event_timestamp` text,
	`event_type` text NOT NULL,
	`sequence_number` integer NOT NULL,
	`legacy_payload` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `classification_audit_opportunity_sequence` ON `classification_audit` (`opportunity_id`,`sequence_number`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `classification_audit_timestamp` ON `classification_audit` (`event_timestamp`);--> statement-breakpoint
INSERT INTO `classification_audit` (
	`event_id`,
	`opportunity_id`,
	`opportunity_name`,
	`previous_classification`,
	`new_classification`,
	`reviewer_identity`,
	`reviewer_name`,
	`reason`,
	`event_timestamp`,
	`event_type`,
	`sequence_number`,
	`legacy_payload`
)
SELECT
	'legacy:' || json_extract(opportunity.value, '$.id') || ':' || history.key,
	json_extract(opportunity.value, '$.id'),
	NULL,
	CASE WHEN json_type(history.value, '$.from') = 'text' THEN json_extract(history.value, '$.from') END,
	CASE WHEN json_type(history.value, '$.to') = 'text' THEN json_extract(history.value, '$.to') END,
	NULL,
	CASE WHEN json_type(history.value, '$.reviewer') = 'text' THEN json_extract(history.value, '$.reviewer') END,
	CASE WHEN json_type(history.value, '$.reason') = 'text' THEN json_extract(history.value, '$.reason') END,
	CASE WHEN json_type(history.value, '$.changedAt') = 'text' THEN json_extract(history.value, '$.changedAt') END,
	'legacy_import',
	CAST(history.key AS INTEGER) + 1,
	CASE WHEN history.type IN ('object', 'array') THEN history.value ELSE json_quote(history.value) END
FROM `workspace` AS saved
CROSS JOIN json_each(saved.`data`, '$.opportunities') AS opportunity
CROSS JOIN json_each(opportunity.value, '$.classificationHistory') AS history
WHERE json_type(saved.`data`, '$.opportunities') = 'array'
	AND json_type(opportunity.value, '$.id') = 'text'
	AND json_type(opportunity.value, '$.classificationHistory') = 'array'
ON CONFLICT DO NOTHING;--> statement-breakpoint
UPDATE `workspace` AS saved
SET `data` = json_set(
	saved.`data`,
	'$.opportunities',
	json((
		SELECT json_group_array(
			CASE
				WHEN json_type(opportunity.value, '$.id') = 'text'
					AND json_type(opportunity.value, '$.classificationHistory') = 'array'
					AND json_array_length(json(opportunity.value), '$.classificationHistory') > 0
					AND NOT EXISTS (
						SELECT 1
						FROM json_each(opportunity.value, '$.classificationHistory') AS history
						WHERE NOT EXISTS (
							SELECT 1
							FROM `classification_audit` AS audit
							WHERE audit.`event_id` =
								'legacy:' || json_extract(opportunity.value, '$.id') || ':' || history.key
								AND audit.`opportunity_id` = json_extract(opportunity.value, '$.id')
								AND audit.`opportunity_name` IS NULL
								AND audit.`previous_classification` IS
									CASE WHEN json_type(history.value, '$.from') = 'text'
										THEN json_extract(history.value, '$.from')
									END
								AND audit.`new_classification` IS
									CASE WHEN json_type(history.value, '$.to') = 'text'
										THEN json_extract(history.value, '$.to')
									END
								AND audit.`reviewer_identity` IS NULL
								AND audit.`reviewer_name` IS
									CASE WHEN json_type(history.value, '$.reviewer') = 'text'
										THEN json_extract(history.value, '$.reviewer')
									END
								AND audit.`reason` IS
									CASE WHEN json_type(history.value, '$.reason') = 'text'
										THEN json_extract(history.value, '$.reason')
									END
								AND audit.`event_timestamp` IS
									CASE WHEN json_type(history.value, '$.changedAt') = 'text'
										THEN json_extract(history.value, '$.changedAt')
									END
								AND audit.`event_type` = 'legacy_import'
								AND audit.`sequence_number` = CAST(history.key AS INTEGER) + 1
								AND audit.`legacy_payload` IS
									CASE WHEN history.type IN ('object', 'array')
										THEN history.value
										ELSE json_quote(history.value)
									END
						)
					)
				THEN json(json_remove(opportunity.value, '$.classificationHistory'))
				ELSE json(opportunity.value)
			END
		)
		FROM json_each(saved.`data`, '$.opportunities') AS opportunity
	))
)
WHERE json_type(saved.`data`, '$.opportunities') = 'array'
	AND EXISTS (
		SELECT 1
		FROM json_each(saved.`data`, '$.opportunities') AS opportunity
		WHERE json_type(opportunity.value, '$.id') = 'text'
			AND json_type(opportunity.value, '$.classificationHistory') = 'array'
	);