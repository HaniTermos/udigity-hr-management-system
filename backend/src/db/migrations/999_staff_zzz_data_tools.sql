-- 2026-11-24 data tools (modules/datatools): delete = archive everywhere (Owner decision). Targets had no archive:
-- an archived target is hidden from lists and progress, and can be restored. Additive; UPDATE is already granted.
ALTER TABLE targets ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_targets_active ON targets(employee_id) WHERE archived_at IS NULL;
