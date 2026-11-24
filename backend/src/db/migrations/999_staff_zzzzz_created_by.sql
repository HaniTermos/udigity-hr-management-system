-- 2026-11-24: who created a target / work item (shown as "Created by" on the lists). Additive only: new nullable
-- columns, backfilled from the audit trail for existing rows. NULL = created by an automatic rule (system actor) or
-- unknown. Nothing is deleted or rewritten.
ALTER TABLE work_items ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES employees(id) ON DELETE RESTRICT;
ALTER TABLE targets ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES employees(id) ON DELETE RESTRICT;

UPDATE work_items w SET created_by = a.actor_id
  FROM (SELECT DISTINCT ON (entity_id) entity_id, actor_id FROM audit_events
         WHERE event_name = 'work_item.created' AND actor_id IS NOT NULL ORDER BY entity_id, created_at) a
 WHERE w.created_by IS NULL AND a.entity_id = w.id::text;

UPDATE targets t SET created_by = a.actor_id
  FROM (SELECT DISTINCT ON (entity_id) entity_id, actor_id FROM audit_events
         WHERE event_name = 'target.assigned' AND actor_id IS NOT NULL ORDER BY entity_id, created_at) a
 WHERE t.created_by IS NULL AND a.entity_id = t.id::text;
