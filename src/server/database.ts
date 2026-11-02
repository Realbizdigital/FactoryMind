import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { audit, PRUNE_EVENT } from './audit';
import { databasePath } from './config';
export const migrations = [
  {
    version: 1,
    sql: `
CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL, password_hash TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_ms INTEGER NOT NULL, expires_ms INTEGER NOT NULL) STRICT;
CREATE INDEX sessions_user ON sessions(user_id, created_ms);
CREATE TABLE reports (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), client_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('fault','optimization','ergonomics','planning')), title TEXT NOT NULL, summary TEXT NOT NULL, metrics_json TEXT NOT NULL CHECK(json_valid(metrics_json)), status TEXT NOT NULL CHECK(status IN ('new','reviewed')), version INTEGER NOT NULL DEFAULT 1, UNIQUE(user_id, client_id)) STRICT;
CREATE INDEX reports_owner_date ON reports(user_id, created_at DESC, id DESC);
CREATE TABLE assets (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), name TEXT NOT NULL, equipment_type TEXT NOT NULL, location TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('active','maintenance','offline','retired')), version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
CREATE INDEX assets_owner ON assets(user_id, created_at DESC);
CREATE TABLE telemetry (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), asset_id TEXT NOT NULL REFERENCES assets(id), recorded_at TEXT NOT NULL, received_at TEXT NOT NULL, readings_json TEXT NOT NULL CHECK(json_valid(readings_json))) STRICT;
CREATE INDEX telemetry_asset_date ON telemetry(user_id, asset_id, recorded_at DESC, id DESC);
CREATE TABLE work_orders (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), asset_id TEXT REFERENCES assets(id), title TEXT NOT NULL, description TEXT NOT NULL, priority TEXT NOT NULL CHECK(priority IN ('low','medium','high','critical')), status TEXT NOT NULL CHECK(status IN ('open','in_progress','completed','cancelled')), due_at TEXT, version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
CREATE INDEX work_orders_owner ON work_orders(user_id, status, created_at DESC);
CREATE TABLE audit_events (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), event TEXT NOT NULL, resource_id TEXT, metadata_json TEXT NOT NULL CHECK(json_valid(metadata_json)), created_at TEXT NOT NULL) STRICT;
CREATE INDEX audit_owner_date ON audit_events(user_id, created_at DESC, id DESC);
CREATE TABLE rate_counters (scope TEXT NOT NULL, subject TEXT NOT NULL, bucket INTEGER NOT NULL, count INTEGER NOT NULL CHECK(count >= 0), expires_ms INTEGER NOT NULL, PRIMARY KEY(scope, subject, bucket)) STRICT;
`,
  },
  {
    version: 2,
    sql: `
CREATE TABLE api_tokens (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, prefix TEXT NOT NULL, scopes_json TEXT NOT NULL CHECK(json_valid(scopes_json)), asset_id TEXT REFERENCES assets(id), created_ms INTEGER NOT NULL, expires_ms INTEGER NOT NULL, last_used_ms INTEGER, revoked_ms INTEGER) STRICT;
CREATE INDEX api_tokens_owner ON api_tokens(user_id, created_ms DESC);
CREATE TABLE telemetry_batches (user_id TEXT NOT NULL REFERENCES users(id), asset_id TEXT NOT NULL REFERENCES assets(id), batch_id TEXT NOT NULL, request_hash TEXT NOT NULL, accepted INTEGER NOT NULL CHECK(accepted > 0), created_ms INTEGER NOT NULL, PRIMARY KEY(user_id, asset_id, batch_id)) STRICT;
CREATE INDEX telemetry_batches_expiry ON telemetry_batches(created_ms);
`,
  },
  {
    version: 3,
    sql: `
CREATE TABLE alert_rules (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), asset_id TEXT NOT NULL REFERENCES assets(id), name TEXT NOT NULL, metric TEXT NOT NULL, operator TEXT NOT NULL CHECK(operator IN ('gt','gte','lt','lte')), threshold REAL NOT NULL, severity TEXT NOT NULL CHECK(severity IN ('warning','critical')), enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), create_work_order INTEGER NOT NULL CHECK(create_work_order IN (0,1)), version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
CREATE INDEX alert_rules_owner ON alert_rules(user_id, created_at DESC, id DESC);
CREATE INDEX alert_rules_asset ON alert_rules(user_id, asset_id, enabled);
CREATE TABLE alerts (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), rule_id TEXT REFERENCES alert_rules(id) ON DELETE SET NULL, asset_id TEXT NOT NULL REFERENCES assets(id), work_order_id TEXT REFERENCES work_orders(id), rule_name TEXT NOT NULL, metric TEXT NOT NULL, operator TEXT NOT NULL CHECK(operator IN ('gt','gte','lt','lte')), threshold REAL NOT NULL, severity TEXT NOT NULL CHECK(severity IN ('warning','critical')), status TEXT NOT NULL CHECK(status IN ('open','acknowledged','resolved')), first_value REAL NOT NULL, last_value REAL NOT NULL, peak_value REAL NOT NULL, occurrences INTEGER NOT NULL CHECK(occurrences > 0), first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, cleared_at TEXT, acknowledged_at TEXT, resolved_at TEXT, version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
CREATE INDEX alerts_owner_seen ON alerts(user_id, status, last_seen_at DESC, id DESC);
CREATE UNIQUE INDEX alerts_active_rule ON alerts(rule_id) WHERE status != 'resolved';
`,
  },
  {
    version: 4,
    sql: `
ALTER TABLE work_orders ADD COLUMN maintenance_type TEXT CHECK(maintenance_type IS NULL OR maintenance_type IN ('corrective','preventive','inspection'));
ALTER TABLE work_orders ADD COLUMN started_at TEXT;
ALTER TABLE work_orders ADD COLUMN completed_at TEXT;
CREATE INDEX work_orders_completed ON work_orders(user_id, completed_at);
CREATE INDEX work_orders_asset_created ON work_orders(user_id, asset_id, created_at);
`,
  },
  {
    version: 5,
    sql: `
CREATE TABLE maintenance_schedules (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), asset_id TEXT REFERENCES assets(id), title TEXT NOT NULL, description TEXT NOT NULL, priority TEXT NOT NULL CHECK(priority IN ('low','medium','high','critical')), maintenance_type TEXT NOT NULL CHECK(maintenance_type IN ('preventive','inspection')), interval_days INTEGER NOT NULL CHECK(interval_days BETWEEN 1 AND 3650), lead_days INTEGER NOT NULL CHECK(lead_days >= 0 AND lead_days < interval_days), next_due_at TEXT NOT NULL, active INTEGER NOT NULL CHECK(active IN (0,1)), last_generated_at TEXT, version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
CREATE INDEX maintenance_schedules_owner ON maintenance_schedules(user_id, created_at DESC, id DESC);
CREATE INDEX maintenance_schedules_due ON maintenance_schedules(user_id, active, next_due_at);
ALTER TABLE work_orders ADD COLUMN schedule_id TEXT REFERENCES maintenance_schedules(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX work_orders_schedule_due ON work_orders(schedule_id, due_at) WHERE schedule_id IS NOT NULL;
`,
  },
  {
    version: 6,
    sql: `
CREATE TABLE production_runs (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), asset_id TEXT NOT NULL REFERENCES assets(id), started_at TEXT NOT NULL, ended_at TEXT NOT NULL, planned_minutes REAL NOT NULL CHECK(planned_minutes > 0), downtime_minutes REAL NOT NULL CHECK(downtime_minutes >= 0 AND downtime_minutes <= planned_minutes), ideal_cycle_seconds REAL NOT NULL CHECK(ideal_cycle_seconds > 0), total_count INTEGER NOT NULL CHECK(total_count >= 0), good_count INTEGER NOT NULL CHECK(good_count >= 0 AND good_count <= total_count), downtime_json TEXT NOT NULL CHECK(json_valid(downtime_json)), notes TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, CHECK(ended_at > started_at)) STRICT;
CREATE INDEX production_runs_owner_start ON production_runs(user_id, started_at DESC, id DESC);
CREATE INDEX production_runs_asset_start ON production_runs(user_id, asset_id, started_at);
`,
  },
  {
    version: 7,
    sql: `
CREATE TABLE parts (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), sku TEXT NOT NULL COLLATE NOCASE, name TEXT NOT NULL, unit TEXT NOT NULL, unit_cost REAL NOT NULL CHECK(unit_cost >= 0), on_hand REAL NOT NULL CHECK(on_hand >= 0), reorder_point REAL NOT NULL CHECK(reorder_point >= 0), reorder_quantity REAL NOT NULL CHECK(reorder_quantity >= 0), location TEXT NOT NULL, active INTEGER NOT NULL CHECK(active IN (0,1)), version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(user_id, sku)) STRICT;
CREATE INDEX parts_owner_name ON parts(user_id, name, id);
CREATE TABLE part_transactions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), part_id TEXT NOT NULL REFERENCES parts(id), work_order_id TEXT REFERENCES work_orders(id), kind TEXT NOT NULL CHECK(kind IN ('receive','adjust','issue','return')), quantity REAL NOT NULL CHECK(quantity != 0), unit_cost REAL NOT NULL CHECK(unit_cost >= 0), balance_after REAL NOT NULL CHECK(balance_after >= 0), note TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
CREATE INDEX part_transactions_part ON part_transactions(user_id, part_id, created_at DESC, id DESC);
CREATE INDEX part_transactions_order ON part_transactions(user_id, work_order_id, part_id);
`,
  },
  {
    version: 8,
    sql: `
CREATE TABLE labor_entries (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), work_order_id TEXT NOT NULL REFERENCES work_orders(id), technician TEXT NOT NULL, performed_at TEXT NOT NULL, hours REAL NOT NULL CHECK(hours > 0 AND hours <= 24), hourly_rate REAL NOT NULL CHECK(hourly_rate >= 0), note TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
CREATE INDEX labor_entries_order ON labor_entries(user_id, work_order_id, performed_at);
CREATE INDEX labor_entries_performed ON labor_entries(user_id, performed_at);
CREATE INDEX part_transactions_created ON part_transactions(user_id, created_at);
`,
  },
  {
    version: 9,
    sql: `
CREATE TABLE work_order_checklist (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), work_order_id TEXT NOT NULL REFERENCES work_orders(id), position INTEGER NOT NULL, description TEXT NOT NULL, required INTEGER NOT NULL CHECK(required IN (0,1)), done_at TEXT, note TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(work_order_id, position)) STRICT;
CREATE INDEX work_order_checklist_order ON work_order_checklist(user_id, work_order_id, position);
ALTER TABLE maintenance_schedules ADD COLUMN checklist_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(checklist_json));
`,
  },
  {
    version: 10,
    sql: `
ALTER TABLE assets ADD COLUMN parent_id TEXT REFERENCES assets(id) CHECK(parent_id IS NULL OR parent_id <> id);
CREATE INDEX assets_parent ON assets(user_id, parent_id);
`,
  },
  {
    version: 11,
    sql: `
CREATE TABLE webhooks (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), name TEXT NOT NULL, url TEXT NOT NULL, secret TEXT NOT NULL, events_json TEXT NOT NULL CHECK(json_valid(events_json) AND json_array_length(events_json) > 0), enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), failure_streak INTEGER NOT NULL DEFAULT 0 CHECK(failure_streak >= 0), last_delivery_at TEXT, last_status TEXT CHECK(last_status IN ('delivered','failed')), version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
CREATE INDEX webhooks_owner ON webhooks(user_id, enabled);
CREATE TABLE webhook_deliveries (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE, event TEXT NOT NULL, payload_json TEXT NOT NULL CHECK(json_valid(payload_json)), status TEXT NOT NULL CHECK(status IN ('pending','delivered','failed')), attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0), next_attempt_ms INTEGER, response_status INTEGER, error TEXT, created_at TEXT NOT NULL, completed_at TEXT, CHECK((status = 'pending') = (next_attempt_ms IS NOT NULL))) STRICT;
CREATE INDEX webhook_deliveries_due ON webhook_deliveries(status, next_attempt_ms);
CREATE INDEX webhook_deliveries_hook ON webhook_deliveries(webhook_id, created_at);
`,
  },
  {
    version: 12,
    sql: `
ALTER TABLE users ADD COLUMN totp_secret TEXT;
ALTER TABLE users ADD COLUMN totp_pending_secret TEXT;
ALTER TABLE users ADD COLUMN totp_enabled_at TEXT;
ALTER TABLE users ADD COLUMN totp_last_step INTEGER;
CREATE TABLE recovery_codes (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, code_hash TEXT NOT NULL, created_at TEXT NOT NULL, used_at TEXT, PRIMARY KEY(user_id, code_hash)) STRICT;
ALTER TABLE sessions ADD COLUMN id TEXT;
ALTER TABLE sessions ADD COLUMN user_agent TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN last_seen_ms INTEGER;
UPDATE sessions SET id = (SELECT lower(substr(h, 1, 8) || '-' || substr(h, 9, 4) || '-4' || substr(h, 14, 3) || '-8' || substr(h, 18, 3) || '-' || substr(h, 21, 12)) FROM (SELECT hex(randomblob(16)) AS h WHERE sessions.token_hash IS NOT NULL)) WHERE id IS NULL;
CREATE UNIQUE INDEX sessions_public_id ON sessions(id);
`,
  },
  {
    version: 13,
    sql: `
CREATE TABLE workspace_invitations (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES users(id), role TEXT NOT NULL CHECK(role IN ('admin','planner','technician','viewer')), code_hash TEXT NOT NULL UNIQUE, created_by TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL, expires_ms INTEGER NOT NULL, accepted_by TEXT REFERENCES users(id), accepted_at TEXT, revoked_at TEXT) STRICT;
CREATE INDEX workspace_invitations_owner ON workspace_invitations(workspace_id, created_at);
CREATE TABLE workspace_members (workspace_id TEXT NOT NULL REFERENCES users(id), user_id TEXT NOT NULL REFERENCES users(id), role TEXT NOT NULL CHECK(role IN ('admin','planner','technician','viewer')), invitation_id TEXT REFERENCES workspace_invitations(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(workspace_id, user_id), CHECK(workspace_id <> user_id)) STRICT;
CREATE INDEX workspace_members_user ON workspace_members(user_id);
ALTER TABLE sessions ADD COLUMN workspace_id TEXT REFERENCES users(id);
ALTER TABLE audit_events ADD COLUMN actor_id TEXT;
ALTER TABLE users ADD COLUMN team_requires_mfa INTEGER NOT NULL DEFAULT 0 CHECK(team_requires_mfa IN (0,1));
`,
  },
  {
    version: 14,
    sql: `
CREATE TABLE failure_codes (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), kind TEXT NOT NULL CHECK(kind IN ('problem','cause','remedy')), code TEXT NOT NULL CHECK(length(code) BETWEEN 2 AND 20), label TEXT NOT NULL, active INTEGER NOT NULL CHECK(active IN (0,1)), created_at TEXT NOT NULL, UNIQUE(user_id, kind, code)) STRICT;
ALTER TABLE work_orders ADD COLUMN problem_code TEXT;
ALTER TABLE work_orders ADD COLUMN cause_code TEXT;
ALTER TABLE work_orders ADD COLUMN remedy_code TEXT;
ALTER TABLE work_orders ADD COLUMN downtime_minutes REAL CHECK(downtime_minutes IS NULL OR (downtime_minutes >= 0 AND downtime_minutes <= 527040));
`,
  },
  {
    version: 15,
    sql: `
CREATE TABLE meter_plans (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), asset_id TEXT NOT NULL REFERENCES assets(id), title TEXT NOT NULL, description TEXT NOT NULL, priority TEXT NOT NULL CHECK(priority IN ('low','medium','high','critical')), maintenance_type TEXT NOT NULL CHECK(maintenance_type IN ('preventive','inspection')), metric TEXT NOT NULL, interval REAL NOT NULL CHECK(interval > 0), lead REAL NOT NULL CHECK(lead >= 0 AND lead < interval), next_due REAL NOT NULL, last_value REAL, last_reading_at TEXT, last_generated_at TEXT, active INTEGER NOT NULL CHECK(active IN (0,1)), checklist_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(checklist_json)), cycle INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
CREATE INDEX meter_plans_asset ON meter_plans(user_id, asset_id, active);
ALTER TABLE work_orders ADD COLUMN meter_plan_id TEXT REFERENCES meter_plans(id);
ALTER TABLE work_orders ADD COLUMN meter_due REAL;
ALTER TABLE work_orders ADD COLUMN meter_cycle INTEGER;
CREATE UNIQUE INDEX work_orders_meter_due ON work_orders(meter_plan_id, meter_cycle, meter_due) WHERE meter_plan_id IS NOT NULL;
`,
  },
  {
    version: 16,
    sql: `
ALTER TABLE audit_events ADD COLUMN seq INTEGER;
ALTER TABLE audit_events ADD COLUMN prev_hash TEXT;
ALTER TABLE audit_events ADD COLUMN hash TEXT;
CREATE UNIQUE INDEX audit_events_chain ON audit_events(user_id, seq) WHERE seq IS NOT NULL;
CREATE TABLE audit_anchors (user_id TEXT PRIMARY KEY REFERENCES users(id), seq INTEGER NOT NULL CHECK(seq > 0), hash TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
`,
  },
  {
    version: 17,
    sql: `
CREATE TABLE purchase_orders (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), number INTEGER NOT NULL CHECK(number > 0), supplier TEXT NOT NULL CHECK(length(supplier) BETWEEN 1 AND 120), supplier_reference TEXT NOT NULL CHECK(length(supplier_reference) <= 64), supplier_email TEXT CHECK(supplier_email IS NULL OR length(supplier_email) <= 254), status TEXT NOT NULL CHECK(status IN ('draft','ordered','partially_received','received','cancelled')), expected_at TEXT, note TEXT NOT NULL CHECK(length(note) <= 1000), ordered_at TEXT, closed_at TEXT, version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(user_id, number), CHECK((status IN ('received','cancelled')) = (closed_at IS NOT NULL)), CHECK(status IN ('draft','cancelled') OR ordered_at IS NOT NULL)) STRICT;
CREATE INDEX purchase_orders_status ON purchase_orders(user_id, status, number);
CREATE TABLE purchase_order_lines (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), purchase_order_id TEXT NOT NULL REFERENCES purchase_orders(id), part_id TEXT NOT NULL REFERENCES parts(id), position INTEGER NOT NULL CHECK(position > 0), quantity REAL NOT NULL CHECK(quantity > 0 AND quantity <= 1e9), unit_cost REAL NOT NULL CHECK(unit_cost >= 0), received_quantity REAL NOT NULL DEFAULT 0 CHECK(received_quantity >= 0 AND received_quantity <= quantity), UNIQUE(purchase_order_id, position), UNIQUE(purchase_order_id, part_id)) STRICT;
CREATE INDEX purchase_order_lines_order ON purchase_order_lines(user_id, purchase_order_id, position);
CREATE INDEX purchase_order_lines_part ON purchase_order_lines(user_id, part_id);
`,
  },
  {
    version: 18,
    sql: `
CREATE TABLE work_requests (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), number INTEGER NOT NULL CHECK(number > 0), asset_id TEXT REFERENCES assets(id), title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 160), title_key TEXT NOT NULL, description TEXT NOT NULL CHECK(length(description) <= 2000), location TEXT NOT NULL CHECK(length(location) <= 150), urgency TEXT NOT NULL CHECK(urgency IN ('low','normal','urgent')), status TEXT NOT NULL CHECK(status IN ('open','accepted','declined')), requested_by TEXT REFERENCES users(id), requested_via TEXT NOT NULL CHECK(requested_via = 'session' OR length(requested_via) = 36), work_order_id TEXT REFERENCES work_orders(id), decision_note TEXT NOT NULL CHECK(length(decision_note) <= 1000), decided_by TEXT REFERENCES users(id), decided_at TEXT, version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(user_id, number), CHECK((status = 'accepted') = (work_order_id IS NOT NULL)), CHECK((status = 'open') = (decided_at IS NULL)), CHECK(status <> 'open' OR decided_by IS NULL), CHECK(status <> 'declined' OR length(decision_note) > 0)) STRICT;
CREATE INDEX work_requests_status ON work_requests(user_id, status, number);
CREATE INDEX work_requests_open_title ON work_requests(user_id, title_key, created_at) WHERE status = 'open';
CREATE UNIQUE INDEX work_requests_order ON work_requests(work_order_id) WHERE work_order_id IS NOT NULL;
ALTER TABLE work_orders ADD COLUMN work_request_id TEXT REFERENCES work_requests(id);
CREATE UNIQUE INDEX work_orders_request ON work_orders(work_request_id) WHERE work_request_id IS NOT NULL;
`,
  },
  {
    version: 19,
    sql: `
CREATE TABLE crafts (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), name TEXT NOT NULL COLLATE NOCASE CHECK(length(name) BETWEEN 1 AND 60), active INTEGER NOT NULL CHECK(active IN (0,1)), version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(user_id, name)) STRICT;
CREATE TABLE technicians (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), member_id TEXT REFERENCES users(id), name TEXT COLLATE NOCASE CHECK(name IS NULL OR length(name) BETWEEN 1 AND 80), weekly_hours REAL NOT NULL CHECK(weekly_hours >= 0 AND weekly_hours <= 168), active INTEGER NOT NULL CHECK(active IN (0,1)), version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, CHECK((member_id IS NULL) <> (name IS NULL))) STRICT;
CREATE UNIQUE INDEX technicians_member ON technicians(user_id, member_id) WHERE member_id IS NOT NULL;
CREATE UNIQUE INDEX technicians_contractor ON technicians(user_id, name) WHERE member_id IS NULL;
CREATE TABLE technician_crafts (user_id TEXT NOT NULL REFERENCES users(id), technician_id TEXT NOT NULL REFERENCES technicians(id), craft_id TEXT NOT NULL REFERENCES crafts(id), PRIMARY KEY(technician_id, craft_id)) STRICT;
CREATE INDEX technician_crafts_craft ON technician_crafts(user_id, craft_id);
ALTER TABLE work_orders ADD COLUMN assignee_id TEXT REFERENCES technicians(id);
ALTER TABLE work_orders ADD COLUMN craft_id TEXT REFERENCES crafts(id);
ALTER TABLE work_orders ADD COLUMN estimated_hours REAL CHECK(estimated_hours IS NULL OR (estimated_hours > 0 AND estimated_hours <= 10000));
CREATE INDEX work_orders_assignee ON work_orders(user_id, assignee_id, status) WHERE assignee_id IS NOT NULL;
`,
  },
  {
    version: 20,
    sql: `
ALTER TABLE maintenance_schedules ADD COLUMN craft_id TEXT REFERENCES crafts(id);
ALTER TABLE maintenance_schedules ADD COLUMN estimated_hours REAL CHECK(estimated_hours IS NULL OR (estimated_hours > 0 AND estimated_hours <= 10000));
ALTER TABLE meter_plans ADD COLUMN craft_id TEXT REFERENCES crafts(id);
ALTER TABLE meter_plans ADD COLUMN estimated_hours REAL CHECK(estimated_hours IS NULL OR (estimated_hours > 0 AND estimated_hours <= 10000));
`,
  },
  {
    version: 21,
    sql: `
ALTER TABLE work_orders ADD COLUMN scheduled_week TEXT CHECK(scheduled_week IS NULL OR scheduled_week GLOB '[1-9][0-9][0-9][0-9]-W[0-5][0-9]');
CREATE INDEX work_orders_week ON work_orders(user_id, scheduled_week) WHERE scheduled_week IS NOT NULL;
`,
  },
  {
    version: 22,
    sql: `
CREATE TABLE sla_targets (user_id TEXT NOT NULL REFERENCES users(id), priority TEXT NOT NULL CHECK(priority IN ('low','medium','high','critical')), response_hours REAL CHECK(response_hours IS NULL OR (response_hours >= 0.25 AND response_hours <= 8760)), resolution_hours REAL CHECK(resolution_hours IS NULL OR (resolution_hours >= 0.25 AND resolution_hours <= 8760)), version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(user_id, priority), CHECK(response_hours IS NULL OR resolution_hours IS NULL OR response_hours <= resolution_hours)) STRICT;
ALTER TABLE work_orders ADD COLUMN sla_response_due_at TEXT;
ALTER TABLE work_orders ADD COLUMN sla_resolution_due_at TEXT;
ALTER TABLE work_orders ADD COLUMN sla_responded_at TEXT;
ALTER TABLE work_orders ADD COLUMN sla_resolved_at TEXT;
ALTER TABLE work_orders ADD COLUMN sla_response_breached_at TEXT;
ALTER TABLE work_orders ADD COLUMN sla_resolution_breached_at TEXT;
UPDATE work_orders SET sla_responded_at = started_at, sla_resolved_at = completed_at;
CREATE INDEX work_orders_sla_response ON work_orders(sla_response_due_at) WHERE status = 'open' AND sla_responded_at IS NULL AND sla_response_breached_at IS NULL AND sla_response_due_at IS NOT NULL;
CREATE INDEX work_orders_sla_resolution ON work_orders(sla_resolution_due_at) WHERE status IN ('open','in_progress') AND sla_resolved_at IS NULL AND sla_resolution_breached_at IS NULL AND sla_resolution_due_at IS NOT NULL;
`,
  },
  {
    version: 23,
    sql: `
CREATE TABLE isolation_procedures (asset_id TEXT PRIMARY KEY REFERENCES assets(id), user_id TEXT NOT NULL REFERENCES users(id), points_json TEXT NOT NULL CHECK(json_valid(points_json) AND json_type(points_json) = 'array' AND json_array_length(points_json) <= 30), version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
CREATE INDEX isolation_procedures_owner ON isolation_procedures(user_id, asset_id);
CREATE TABLE permits (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), number INTEGER NOT NULL CHECK(number > 0), work_order_id TEXT NOT NULL REFERENCES work_orders(id), asset_id TEXT NOT NULL REFERENCES assets(id), procedure_version INTEGER NOT NULL CHECK(procedure_version > 0), status TEXT NOT NULL CHECK(status IN ('issued','closed','cancelled')), note TEXT NOT NULL CHECK(length(note) <= 1000), issued_by TEXT NOT NULL REFERENCES users(id), closed_by TEXT REFERENCES users(id), closed_at TEXT, version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(user_id, number), CHECK((status = 'issued') = (closed_at IS NULL)), CHECK((closed_at IS NULL) = (closed_by IS NULL))) STRICT;
CREATE UNIQUE INDEX permits_issued_order ON permits(work_order_id) WHERE status = 'issued';
CREATE INDEX permits_order ON permits(user_id, work_order_id, number);
CREATE INDEX permits_issued_asset ON permits(user_id, asset_id) WHERE status = 'issued';
CREATE TABLE permit_isolations (user_id TEXT NOT NULL REFERENCES users(id), permit_id TEXT NOT NULL REFERENCES permits(id), position INTEGER NOT NULL CHECK(position BETWEEN 1 AND 30), energy_type TEXT NOT NULL CHECK(energy_type IN ('electrical','pneumatic','hydraulic','thermal','chemical','mechanical','gravity')), location TEXT NOT NULL CHECK(length(location) BETWEEN 1 AND 150), method TEXT NOT NULL CHECK(length(method) BETWEEN 1 AND 300), verification TEXT NOT NULL CHECK(length(verification) BETWEEN 1 AND 300), applied_by TEXT CHECK(applied_by IS NULL OR length(applied_by) BETWEEN 1 AND 80), applied_at TEXT, applied_recorder TEXT REFERENCES users(id), verified_by TEXT CHECK(verified_by IS NULL OR length(verified_by) BETWEEN 1 AND 80), verified_at TEXT, verified_recorder TEXT REFERENCES users(id), removed_by TEXT CHECK(removed_by IS NULL OR length(removed_by) BETWEEN 1 AND 80), removed_at TEXT, removed_recorder TEXT REFERENCES users(id), PRIMARY KEY(permit_id, position), CHECK((applied_at IS NULL) = (applied_by IS NULL) AND (applied_at IS NULL) = (applied_recorder IS NULL)), CHECK((verified_at IS NULL) = (verified_by IS NULL) AND (verified_at IS NULL) = (verified_recorder IS NULL)), CHECK((removed_at IS NULL) = (removed_by IS NULL) AND (removed_at IS NULL) = (removed_recorder IS NULL)), CHECK(verified_at IS NULL OR applied_at IS NOT NULL), CHECK(removed_at IS NULL OR applied_at IS NOT NULL)) STRICT;
CREATE TRIGGER work_orders_isolated_start BEFORE UPDATE OF status, asset_id ON work_orders
WHEN NEW.status = 'in_progress' AND (OLD.status <> 'in_progress' OR NEW.asset_id IS NOT OLD.asset_id)
  AND (SELECT json_array_length(p.points_json) FROM isolation_procedures p WHERE p.asset_id = NEW.asset_id AND p.user_id = NEW.user_id) > 0
  AND NOT EXISTS (SELECT 1 FROM permits m JOIN isolation_procedures p ON p.asset_id = m.asset_id AND p.user_id = m.user_id WHERE m.work_order_id = NEW.id AND m.user_id = NEW.user_id AND m.asset_id = NEW.asset_id AND m.status = 'issued' AND (SELECT count(*) FROM permit_isolations i WHERE i.permit_id = m.id AND i.user_id = m.user_id AND i.verified_at IS NOT NULL AND i.removed_at IS NULL) = json_array_length(p.points_json))
BEGIN SELECT RAISE(ABORT, 'Work on an asset with an isolation procedure starts only under a permit with every isolation applied and verified.'); END;
CREATE TRIGGER work_orders_isolated_insert BEFORE INSERT ON work_orders
WHEN NEW.status IN ('in_progress','completed')
  AND (SELECT json_array_length(p.points_json) FROM isolation_procedures p WHERE p.asset_id = NEW.asset_id AND p.user_id = NEW.user_id) > 0
BEGIN SELECT RAISE(ABORT, 'Work on an asset with an isolation procedure is opened first and started under a permit.'); END;
CREATE TRIGGER work_orders_permit_hold BEFORE UPDATE OF status, asset_id ON work_orders
WHEN (NEW.status NOT IN ('open','in_progress') OR NEW.asset_id IS NOT OLD.asset_id)
  AND EXISTS (SELECT 1 FROM permits m WHERE m.work_order_id = NEW.id AND m.user_id = NEW.user_id AND m.status = 'issued')
BEGIN SELECT RAISE(ABORT, 'A work order with a permit in force stays open or in progress on its asset.'); END;
CREATE TRIGGER permits_close_restored BEFORE UPDATE OF status ON permits
WHEN NEW.status = 'closed'
  AND EXISTS (SELECT 1 FROM permit_isolations i WHERE i.permit_id = NEW.id AND i.user_id = NEW.user_id AND i.applied_at IS NOT NULL AND i.removed_at IS NULL)
BEGIN SELECT RAISE(ABORT, 'A permit closes only once every applied isolation is removed.'); END;
CREATE TRIGGER permits_final BEFORE UPDATE ON permits WHEN OLD.status <> 'issued'
BEGIN SELECT RAISE(ABORT, 'A closed permit is a record and does not change.'); END;
CREATE TRIGGER permits_kept BEFORE DELETE ON permits
BEGIN SELECT RAISE(ABORT, 'Permits are kept as a record.'); END;
CREATE TRIGGER permit_isolations_written_once BEFORE UPDATE ON permit_isolations
WHEN (SELECT m.status FROM permits m WHERE m.id = OLD.permit_id) <> 'issued'
  OR (NEW.user_id, NEW.permit_id, NEW.position, NEW.energy_type, NEW.location, NEW.method, NEW.verification) IS NOT (OLD.user_id, OLD.permit_id, OLD.position, OLD.energy_type, OLD.location, OLD.method, OLD.verification)
  OR (OLD.applied_at IS NOT NULL AND (NEW.applied_by, NEW.applied_at, NEW.applied_recorder) IS NOT (OLD.applied_by, OLD.applied_at, OLD.applied_recorder))
  OR (OLD.verified_at IS NOT NULL AND (NEW.verified_by, NEW.verified_at, NEW.verified_recorder) IS NOT (OLD.verified_by, OLD.verified_at, OLD.verified_recorder))
  OR (OLD.removed_at IS NOT NULL AND (NEW.removed_by, NEW.removed_at, NEW.removed_recorder) IS NOT (OLD.removed_by, OLD.removed_at, OLD.removed_recorder))
BEGIN SELECT RAISE(ABORT, 'Isolation records are written once, while their permit is in force.'); END;
CREATE TRIGGER permit_isolations_kept BEFORE DELETE ON permit_isolations
BEGIN SELECT RAISE(ABORT, 'Isolation records are kept with their permit.'); END;
CREATE TRIGGER isolation_procedures_locked BEFORE UPDATE ON isolation_procedures
WHEN EXISTS (SELECT 1 FROM permits m WHERE m.asset_id = OLD.asset_id AND m.user_id = OLD.user_id AND m.status = 'issued')
BEGIN SELECT RAISE(ABORT, 'An isolation procedure does not change while a permit on its asset is in force.'); END;
CREATE TRIGGER isolation_procedures_kept BEFORE DELETE ON isolation_procedures
WHEN EXISTS (SELECT 1 FROM permits m WHERE m.asset_id = OLD.asset_id AND m.user_id = OLD.user_id AND m.status = 'issued')
BEGIN SELECT RAISE(ABORT, 'An isolation procedure does not change while a permit on its asset is in force.'); END;
`,
  },
  {
    version: 24,
    sql: `
CREATE TABLE asset_criticality (asset_id TEXT PRIMARY KEY REFERENCES assets(id), user_id TEXT NOT NULL REFERENCES users(id), safety INTEGER NOT NULL CHECK(safety BETWEEN 1 AND 5), environment INTEGER NOT NULL CHECK(environment BETWEEN 1 AND 5), production INTEGER NOT NULL CHECK(production BETWEEN 1 AND 5), cost INTEGER NOT NULL CHECK(cost BETWEEN 1 AND 5), likelihood INTEGER NOT NULL CHECK(likelihood BETWEEN 1 AND 5), risk_score INTEGER NOT NULL GENERATED ALWAYS AS (max(safety, environment, production, cost) * likelihood) STORED, risk_class TEXT NOT NULL GENERATED ALWAYS AS (CASE WHEN risk_score >= 15 THEN 'A' WHEN risk_score >= 8 THEN 'B' ELSE 'C' END) STORED, note TEXT NOT NULL CHECK(length(note) <= 1000), assessed_by TEXT NOT NULL REFERENCES users(id), assessed_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL) STRICT;
CREATE INDEX asset_criticality_class ON asset_criticality(user_id, risk_class);
`,
  },
  {
    version: 25,
    sql: `
ALTER TABLE permits ADD COLUMN risk_class TEXT CHECK(risk_class IS NULL OR risk_class IN ('A','B','C'));
`,
  },
  {
    version: 26,
    sql: `
DROP TRIGGER permits_close_restored;
CREATE TRIGGER permits_end_restored BEFORE UPDATE OF status ON permits
WHEN NEW.status <> 'issued'
  AND EXISTS (SELECT 1 FROM permit_isolations i WHERE i.permit_id = NEW.id AND i.user_id = NEW.user_id AND i.applied_at IS NOT NULL AND i.removed_at IS NULL)
BEGIN SELECT RAISE(ABORT, 'A permit is closed or cancelled only once every applied isolation is removed.'); END;
`,
  },
];
export function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
export function migrateDatabase(db: DatabaseSync) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT NOT NULL) STRICT'
  );
  const newest = Number(
    db.prepare('SELECT max(version) AS version FROM schema_migrations').get()
      ?.version || 0
  );
  if (newest > migrations.at(-1)!.version)
    throw new Error('Database schema is newer than this application.');
  for (const migration of migrations)
    transaction(db, () => {
      const checksum = createHash('sha256').update(migration.sql).digest('hex');
      const current = db
        .prepare('SELECT checksum FROM schema_migrations WHERE version = ?')
        .get(migration.version);
      if (current) {
        if (current.checksum !== checksum)
          throw new Error('Database migration checksum mismatch.');
        return;
      }
      db.exec(migration.sql);
      db.prepare('INSERT INTO schema_migrations VALUES (?, ?, ?)').run(
        migration.version,
        checksum,
        new Date().toISOString()
      );
    });
}
export function openDatabase(filename: string) {
  if (filename !== ':memory:')
    mkdirSync(dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  try {
    db.exec(
      'PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;'
    );
    migrateDatabase(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
const state = globalThis as typeof globalThis & {
  __factoryMindDatabases?: Map<string, DatabaseSync>;
};
const connections = (state.__factoryMindDatabases ??= new Map<
  string,
  DatabaseSync
>());
export function getDatabase() {
  const filename = databasePath();
  let db = connections.get(filename);
  if (!db) {
    db = openDatabase(filename);
    connections.set(filename, db);
  }
  return db;
}
/**
 * Remove old audit events without breaking each account's hash chain: only a prefix of
 * the chain is deleted, and the last deleted link is kept as the account's anchor so
 * verification can tell pruning from tampering.
 */
function pruneAuditChain(db: DatabaseSync, cutoff: string, now: number) {
  let removed = Number(
    db
      .prepare('DELETE FROM audit_events WHERE seq IS NULL AND created_at < ?')
      .run(cutoff).changes
  );
  const boundaries = db
    .prepare(
      'SELECT user_id, max(seq) AS seq FROM audit_events WHERE seq IS NOT NULL AND created_at < ? GROUP BY user_id'
    )
    .all(cutoff);
  for (const boundary of boundaries) {
    const last = db
      .prepare('SELECT hash FROM audit_events WHERE user_id = ? AND seq = ?')
      .get(String(boundary.user_id), Number(boundary.seq))!;
    db.prepare(
      'INSERT INTO audit_anchors (user_id, seq, hash, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET seq = excluded.seq, hash = excluded.hash, updated_at = excluded.updated_at WHERE excluded.seq > audit_anchors.seq'
    ).run(
      String(boundary.user_id),
      Number(boundary.seq),
      String(last.hash),
      new Date(now).toISOString()
    );
    const count = Number(
      db
        .prepare('DELETE FROM audit_events WHERE user_id = ? AND seq <= ?')
        .run(String(boundary.user_id), Number(boundary.seq)).changes
    );
    removed += count;
    // The prune vouches for the anchor inside the chain, so an anchor moved by hand fails
    // verification instead of passing as retention.
    audit(
      db,
      String(boundary.user_id),
      PRUNE_EVENT,
      null,
      {
        throughSeq: Number(boundary.seq),
        anchorHash: String(last.hash),
        removed: count,
        cutoff,
      },
      now
    );
  }
  return removed;
}
export function pruneDatabase(
  db: DatabaseSync,
  now = Date.now(),
  retentionDays = 90
) {
  return transaction(db, () => ({
    batches: Number(
      db
        .prepare('DELETE FROM telemetry_batches WHERE created_ms < ?')
        .run(now - retentionDays * 86400000).changes
    ),
    sessions: Number(
      db.prepare('DELETE FROM sessions WHERE expires_ms <= ?').run(now).changes
    ),
    counters: Number(
      db.prepare('DELETE FROM rate_counters WHERE expires_ms <= ?').run(now)
        .changes
    ),
    telemetry: Number(
      db
        .prepare('DELETE FROM telemetry WHERE received_at < ?')
        .run(new Date(now - retentionDays * 86400000).toISOString()).changes
    ),
    audit: pruneAuditChain(
      db,
      new Date(now - retentionDays * 86400000).toISOString(),
      now
    ),
    resolvedAlerts: Number(
      db
        .prepare(
          "DELETE FROM alerts WHERE status = 'resolved' AND resolved_at < ?"
        )
        .run(new Date(now - retentionDays * 86400000).toISOString()).changes
    ),
    webhookDeliveries: Number(
      db
        .prepare(
          "DELETE FROM webhook_deliveries WHERE status != 'pending' AND created_at < ?"
        )
        .run(new Date(now - retentionDays * 86400000).toISOString()).changes
    ),
  }));
}
