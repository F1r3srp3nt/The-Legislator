import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const MIGRATIONS: string[] = [
  `
  CREATE TABLE orgs (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, platform_role TEXT NOT NULL DEFAULT 'none', created_at TEXT NOT NULL);
  CREATE TABLE memberships (org_id TEXT NOT NULL REFERENCES orgs(id), user_id TEXT NOT NULL REFERENCES users(id), role TEXT NOT NULL, PRIMARY KEY (org_id, user_id));
  CREATE TABLE api_tokens (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), token_hash TEXT NOT NULL UNIQUE, label TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);

  CREATE TABLE products (id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES orgs(id), name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', profile_json TEXT NOT NULL, gate_policy_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE INDEX products_org ON products(org_id);
  CREATE TABLE components (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, product_id TEXT NOT NULL REFERENCES products(id), json TEXT NOT NULL);
  CREATE TABLE component_links (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, product_id TEXT NOT NULL REFERENCES products(id), json TEXT NOT NULL);
  CREATE TABLE questions (org_id TEXT NOT NULL, product_id TEXT NOT NULL REFERENCES products(id), fact TEXT NOT NULL, json TEXT NOT NULL, status TEXT NOT NULL, answer_json TEXT, answered_by TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (product_id, fact));

  CREATE TABLE rule_versions (id TEXT PRIMARY KEY, rule_id TEXT NOT NULL, version INTEGER NOT NULL, pack_id TEXT NOT NULL, content_hash TEXT NOT NULL, rule_json TEXT NOT NULL, state TEXT NOT NULL, created_at TEXT NOT NULL, activated_at TEXT, proposal_id TEXT);
  CREATE INDEX rule_versions_rule ON rule_versions(rule_id, state);
  CREATE TABLE rule_proposals (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, created_by TEXT NOT NULL, status TEXT NOT NULL, source TEXT NOT NULL, changes_json TEXT NOT NULL, impact_json TEXT NOT NULL, decided_by TEXT, decided_at TEXT, note TEXT);

  CREATE TABLE assessments (id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES orgs(id), product_id TEXT NOT NULL REFERENCES products(id), status TEXT NOT NULL, scope_json TEXT NOT NULL, environment TEXT NOT NULL, build_json TEXT NOT NULL, rule_pins_json TEXT NOT NULL, profile_json TEXT, inputs_json TEXT, scan_json TEXT, coverage_json TEXT, applicability_json TEXT, questions_json TEXT, progress_json TEXT, error TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT, reassessment_eligible INTEGER NOT NULL DEFAULT 0, reassessment_reason TEXT);
  CREATE INDEX assessments_org ON assessments(org_id, product_id);
  CREATE TABLE observations (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, assessment_id TEXT NOT NULL REFERENCES assessments(id), json TEXT NOT NULL, result TEXT NOT NULL, fingerprint TEXT NOT NULL);
  CREATE INDEX observations_asm ON observations(assessment_id);
  CREATE TABLE evidence (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, assessment_id TEXT NOT NULL REFERENCES assessments(id), json TEXT NOT NULL, retention_until TEXT NOT NULL, purged INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX evidence_asm ON evidence(assessment_id);
  CREATE TABLE findings (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, assessment_id TEXT NOT NULL REFERENCES assessments(id), product_id TEXT NOT NULL, json TEXT NOT NULL, category TEXT NOT NULL, severity TEXT NOT NULL, review_state TEXT NOT NULL, owner TEXT NOT NULL DEFAULT '', fingerprint TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE INDEX findings_asm ON findings(assessment_id);
  CREATE INDEX findings_product ON findings(product_id, fingerprint);
  CREATE TABLE finding_events (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, finding_id TEXT NOT NULL, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, data_json TEXT NOT NULL);
  CREATE TABLE legal_reviews (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, finding_id TEXT NOT NULL, reviewer_id TEXT NOT NULL, determination TEXT NOT NULL, basis TEXT NOT NULL, reference TEXT NOT NULL, reviewed_at TEXT NOT NULL);
  CREATE TABLE review_tasks (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, assessment_id TEXT NOT NULL REFERENCES assessments(id), json TEXT NOT NULL, status TEXT NOT NULL, assignee TEXT NOT NULL DEFAULT '', result_json TEXT, completed_by TEXT, completed_at TEXT);

  CREATE TABLE audit_log (seq INTEGER PRIMARY KEY AUTOINCREMENT, org_id TEXT NOT NULL, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL, data_json TEXT NOT NULL, prev_hash TEXT NOT NULL, hash TEXT NOT NULL);
  CREATE INDEX audit_org ON audit_log(org_id, seq);
  CREATE TABLE secrets (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, name TEXT NOT NULL, scope TEXT NOT NULL, ciphertext TEXT NOT NULL, iv TEXT NOT NULL, tag TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE (org_id, name));
  CREATE TABLE webhooks (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, url TEXT NOT NULL, events_json TEXT NOT NULL, secret_id TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
  CREATE TABLE webhook_deliveries (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, webhook_id TEXT NOT NULL, event TEXT NOT NULL, payload_json TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL, last_error TEXT, created_at TEXT NOT NULL);
  CREATE TABLE gate_exceptions (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, product_id TEXT NOT NULL, scope_json TEXT NOT NULL, owner TEXT NOT NULL, reason TEXT NOT NULL, expires_at TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
  `,
  // 2: independently deployable runners (standalone CLI, desktop) and per-assessment execution records.
  `
  CREATE TABLE runners (id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES orgs(id), name TEXT NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL DEFAULT '', capabilities_json TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, platform TEXT NOT NULL DEFAULT '', arch TEXT NOT NULL DEFAULT '', version TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL, created_at TEXT NOT NULL, last_seen_at TEXT, revoked INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX runners_org ON runners(org_id);
  ALTER TABLE assessments ADD COLUMN runner_target TEXT NOT NULL DEFAULT 'embedded';
  ALTER TABLE assessments ADD COLUMN runner_json TEXT;
  ALTER TABLE assessments ADD COLUMN claimed_at TEXT;
  ALTER TABLE assessments ADD COLUMN cancel_requested INTEGER NOT NULL DEFAULT 0;
  `,
];

export type DB = DatabaseSync;

export function openDb(path: string): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number | null };
  const current = row.v ?? 0;
  for (let i = current; i < MIGRATIONS.length; i++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[i]);
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(i + 1, new Date().toISOString());
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  return db;
}

export function tx<T>(db: DB, fn: () => T): T {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
