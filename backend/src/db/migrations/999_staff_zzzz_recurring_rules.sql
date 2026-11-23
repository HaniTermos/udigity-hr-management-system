-- 2026-11-24 automatic records (modules/datatools/recurring.ts): the Owner defines rules that create targets or work
-- items on a schedule (e.g. "monthly target of 40 calls for Maya", "every Monday: send weekly report"). The worker job
-- datatools.recurring runs due rules; recurring_runs makes every (rule, date) run happen at most once.
CREATE TABLE IF NOT EXISTS recurring_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(120) NOT NULL,
  entity VARCHAR(20) NOT NULL CHECK (entity IN ('target', 'work_item')),
  template JSONB NOT NULL,
  frequency VARCHAR(10) NOT NULL CHECK (frequency IN ('daily', 'weekly', 'monthly', 'quarterly')),
  weekday SMALLINT CHECK (weekday BETWEEN 1 AND 7),
  month_day SMALLINT CHECK (month_day BETWEEN 1 AND 28),
  next_run_on DATE NOT NULL,
  last_run_on DATE,
  active BOOLEAN NOT NULL DEFAULT true,
  archived_at TIMESTAMPTZ,
  created_by UUID REFERENCES employees(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_recurring_rules_due ON recurring_rules(next_run_on) WHERE active AND archived_at IS NULL;

CREATE TABLE IF NOT EXISTS recurring_runs (
  rule_id UUID NOT NULL REFERENCES recurring_rules(id) ON DELETE RESTRICT,
  run_on DATE NOT NULL,
  created_entity_id UUID,
  outcome VARCHAR(20) NOT NULL CHECK (outcome IN ('created', 'skipped', 'failed')),
  detail VARCHAR(500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (rule_id, run_on)
);
