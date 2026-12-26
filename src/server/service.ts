/**
 * Domain service over the SQLite store. Every org-scoped query filters by
 * org_id; looking up another organization's resource returns NotFound.
 */
import type { DB } from './db.ts';
import { tx } from './db.ts';
import { SecretBox, hashToken, newToken, type Role } from './security.ts';
import { canonicalJson, newId, nowIso, sha256 } from '../core/util.ts';
import { redactValue } from '../core/redact.ts';
import { ProductProfile, parseProfile, Component, ComponentLink } from '../core/schemas/profile.ts';
import { AssessmentScope, type RunnerInfo, type Finding, type Observation, type ReviewTask, type Evidence, type Question, type Report, type ScanSummary, ReviewState } from '../core/schemas/assessment.ts';
import { Rule, requirementStanding } from '../core/schemas/rule.ts';
import { computeRuleChanges, loadRulePacks, ruleHash, type LoadedRule, type RuleChange } from '../core/rules/registry.ts';
import { evaluate, type EvaluationResult } from '../core/evaluate.ts';
import type { InspectionInputs, ManualResult } from '../core/inputs.ts';
import { buildReport } from '../core/report/build.ts';
import { SEVERITY_RANK, type Severity, type AssessmentCategory } from '../core/schemas/common.ts';
import { z } from 'zod';
import { RunnerCapabilities, RunnerKind, RUNNER_JOB_SCHEMA_VERSION, type RunnerJob } from '../core/schemas/runner.ts';
import { APP_VERSION } from '../core/util.ts';

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export const notFound = (what: string) => new HttpError(404, 'not_found', `${what} not found`);
export const invalid = (msg: string) => new HttpError(400, 'invalid', msg);
export const conflict = (msg: string) => new HttpError(409, 'conflict', msg);

const PLATFORM_ORG = '_platform';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- SQLite rows are untyped at this boundary
type Row = Record<string, any>;
const j = <T>(s: unknown): T => JSON.parse(String(s)) as T;

/** Guidance is never a legal obligation, even when its full text was verified. */
const GUIDANCE = new Set(['recommended_practice', 'regulator_guidance']);
/** Sent with every gate result: the gate informs a release decision and never makes one. */
export const GATE_AUTHORITY = 'Compliance observation only. The release decision belongs to the release authority of the responsible application; "pass" is not an approval.';

export const GatePolicy = z.object({
  /**
   * Legal blocks. A finding in one of these categories blocks only if it is a recorded
   * confirmed violation or at least one requirement is authoritative (active, full-text verified).
   * Excerpt-only or draft rules never produce a mandatory legal block.
   */
  blockCategories: z.array(z.enum(['confirmed_violation', 'suspected_violation', 'potential_risk', 'manual_legal_assessment_required', 'recommendation'])).default(['confirmed_violation', 'suspected_violation']),
  /** Technical blocks: failed checks at or above this severity block regardless of legal status. Labelled as technical, not legal. */
  technical: z.object({ enabled: z.boolean().default(true), minSeverity: z.enum(['info', 'low', 'medium', 'high', 'critical']).default('critical') }).default({ enabled: true, minSeverity: 'critical' }),
  minSeverity: z.enum(['info', 'low', 'medium', 'high', 'critical']).default('high'),
  /** Only findings a human has accepted (or legally confirmed) block when true. */
  onlyReviewed: z.boolean().default(false),
  /** Block when any applicable check family has untested manual checks. */
  requireNoUntested: z.boolean().default(false),
});
export type GatePolicy = z.infer<typeof GatePolicy>;

export const GateExceptionInput = z.object({
  scope: z.object({ fingerprint: z.string().optional(), ruleId: z.string().optional(), checkId: z.string().optional() }).refine((s) => s.fingerprint || s.ruleId || s.checkId, 'exception scope requires fingerprint, ruleId or checkId'),
  owner: z.string().min(1),
  reason: z.string().min(10),
  expiresAt: z.string().datetime({ offset: true }),
});

export const ManualResultInput = z.object({
  result: z.enum(['passed', 'failed', 'inconclusive', 'not_applicable']),
  summary: z.string().min(3).max(2000),
  answers: z.record(z.string(), z.string().max(4000)).default({}),
  evidenceNote: z.string().max(4000).default(''),
});

export const LegalReviewInput = z.object({
  determination: z.enum(['confirmed_violation', 'not_a_violation', 'needs_more_information']),
  basis: z.string().min(20).max(8000),
  reference: z.string().min(3).max(500),
});

const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  open: ['in_review', 'accepted', 'dismissed', 'remediation_in_progress'],
  in_review: ['accepted', 'dismissed', 'open'],
  accepted: ['remediation_in_progress', 'retest_pending', 'dismissed'],
  remediation_in_progress: ['retest_pending', 'accepted'],
  retest_pending: ['remediation_in_progress', 'accepted'],
  dismissed: ['open'],
  verified_fixed: ['open'],
  regressed: ['in_review', 'accepted', 'remediation_in_progress', 'dismissed'],
};

export interface Actor {
  userId: string;
  email: string;
}

export class Service {
  readonly db: DB;
  readonly box: SecretBox;
  readonly evidenceRetentionDays: number;
  constructor(db: DB, box: SecretBox, opts: { evidenceRetentionDays?: number } = {}) {
    this.db = db;
    this.box = box;
    this.evidenceRetentionDays = opts.evidenceRetentionDays ?? 90;
  }

  // ------------------------------------------------------------ identity
  createOrg(name: string): { id: string; name: string } {
    const id = newId('org');
    this.db.prepare('INSERT INTO orgs (id, name, created_at) VALUES (?, ?, ?)').run(id, name, nowIso());
    return { id, name };
  }
  createUser(email: string, name: string, platformRole: 'none' | 'registry_maintainer' = 'none'): { id: string; email: string } {
    const id = newId('usr');
    this.db.prepare('INSERT INTO users (id, email, name, platform_role, created_at) VALUES (?, ?, ?, ?, ?)').run(id, email.toLowerCase(), name, platformRole, nowIso());
    return { id, email: email.toLowerCase() };
  }
  addMember(orgId: string, userId: string, role: Role): void {
    this.db.prepare('INSERT OR REPLACE INTO memberships (org_id, user_id, role) VALUES (?, ?, ?)').run(orgId, userId, role);
  }
  userByEmail(email: string): Row | undefined {
    return this.db.prepare('SELECT * FROM users WHERE email = ?').get(email.toLowerCase()) as Row | undefined;
  }
  membership(orgId: string, userId: string): Role | null {
    const r = this.db.prepare('SELECT role FROM memberships WHERE org_id = ? AND user_id = ?').get(orgId, userId) as Row | undefined;
    return (r?.role as Role) ?? null;
  }
  memberships(userId: string): Array<{ orgId: string; orgName: string; role: Role }> {
    return (this.db.prepare('SELECT m.org_id, o.name, m.role FROM memberships m JOIN orgs o ON o.id = m.org_id WHERE m.user_id = ? ORDER BY o.name').all(userId) as Row[]).map((r) => ({ orgId: String(r.org_id), orgName: String(r.name), role: r.role as Role }));
  }
  issueToken(userId: string, label: string, ttlHours = 8): string {
    const token = newToken();
    this.db.prepare('INSERT INTO api_tokens (id, user_id, token_hash, label, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)').run(newId('tok'), userId, hashToken(token), label, nowIso(), new Date(Date.now() + ttlHours * 3600_000).toISOString());
    return token;
  }
  revokeToken(token: string): void {
    this.db.prepare('UPDATE api_tokens SET revoked = 1 WHERE token_hash = ?').run(hashToken(token));
  }
  resolveToken(token: string): { id: string; email: string; name: string; platformRole: string } | null {
    const r = this.db.prepare('SELECT u.* FROM api_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ? AND t.revoked = 0 AND t.expires_at > ?').get(hashToken(token), nowIso()) as Row | undefined;
    return r ? { id: String(r.id), email: String(r.email), name: String(r.name), platformRole: String(r.platform_role) } : null;
  }

  // ------------------------------------------------------------ audit log (hash chained per org)
  audit(orgId: string, actor: string, action: string, target: string, data: unknown = {}): void {
    const prev = this.db.prepare('SELECT hash FROM audit_log WHERE org_id = ? ORDER BY seq DESC LIMIT 1').get(orgId) as Row | undefined;
    const prevHash = String(prev?.hash ?? 'genesis');
    const at = nowIso();
    const dataJson = canonicalJson(redactValue(data).value);
    const hash = sha256(`${prevHash}|${orgId}|${at}|${actor}|${action}|${target}|${dataJson}`);
    this.db.prepare('INSERT INTO audit_log (org_id, at, actor, action, target, data_json, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(orgId, at, actor, action, target, dataJson, prevHash, hash);
  }
  listAudit(orgId: string, limit = 200): Row[] {
    return (this.db.prepare('SELECT seq, at, actor, action, target, data_json, hash FROM audit_log WHERE org_id = ? ORDER BY seq DESC LIMIT ?').all(orgId, limit) as Row[]).map((r) => ({ ...r, data: j(r.data_json), data_json: undefined }));
  }
  verifyAudit(orgId: string): { ok: boolean; entries: number; brokenAt?: number } {
    const rows = this.db.prepare('SELECT * FROM audit_log WHERE org_id = ? ORDER BY seq').all(orgId) as Row[];
    let prev = 'genesis';
    for (const r of rows) {
      const h = sha256(`${prev}|${r.org_id}|${r.at}|${r.actor}|${r.action}|${r.target}|${r.data_json}`);
      if (r.prev_hash !== prev || r.hash !== h) return { ok: false, entries: rows.length, brokenAt: Number(r.seq) };
      prev = String(r.hash);
    }
    return { ok: true, entries: rows.length };
  }

  // ------------------------------------------------------------ products & inventory
  createProduct(orgId: string, input: { name: string; description?: string; profile?: unknown }, actor: Actor) {
    if (!input.name?.trim()) throw invalid('name is required');
    const profile = ProductProfile.safeParse(input.profile ?? {});
    if (!profile.success) throw invalid(`profile: ${profile.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    const id = newId('prd');
    const now = nowIso();
    this.db.prepare('INSERT INTO products (id, org_id, name, description, profile_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, orgId, input.name.trim().slice(0, 200), (input.description ?? '').slice(0, 2000), JSON.stringify(profile.data), now, now);
    this.audit(orgId, actor.email, 'product.create', id, { name: input.name });
    return this.getProduct(orgId, id);
  }
  listProducts(orgId: string) {
    return (this.db.prepare('SELECT * FROM products WHERE org_id = ? ORDER BY name').all(orgId) as Row[]).map((r) => this.productRow(r));
  }
  getProduct(orgId: string, id: string) {
    const r = this.db.prepare('SELECT * FROM products WHERE org_id = ? AND id = ?').get(orgId, id) as Row | undefined;
    if (!r) throw notFound('product');
    return this.productRow(r);
  }
  private productRow(r: Row) {
    return {
      id: String(r.id),
      name: String(r.name),
      description: String(r.description),
      profile: parseProfile(j(r.profile_json)),
      gatePolicy: r.gate_policy_json ? GatePolicy.parse(j(r.gate_policy_json)) : GatePolicy.parse({}),
      components: (this.db.prepare('SELECT json FROM components WHERE product_id = ?').all(r.id) as Row[]).map((x) => j<Component>(x.json)),
      links: (this.db.prepare('SELECT json FROM component_links WHERE product_id = ?').all(r.id) as Row[]).map((x) => j<ComponentLink>(x.json)),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }
  updateProduct(orgId: string, id: string, patch: { name?: string; description?: string; profile?: unknown }, actor: Actor) {
    const cur = this.getProduct(orgId, id);
    const profile = patch.profile !== undefined ? ProductProfile.safeParse(patch.profile) : { success: true as const, data: cur.profile };
    if (!profile.success) throw invalid(`profile: ${profile.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    this.db.prepare('UPDATE products SET name = ?, description = ?, profile_json = ?, updated_at = ? WHERE org_id = ? AND id = ?').run((patch.name ?? cur.name).slice(0, 200), (patch.description ?? cur.description).slice(0, 2000), JSON.stringify(profile.data), nowIso(), orgId, id);
    this.audit(orgId, actor.email, 'product.update', id, { fields: Object.keys(patch) });
    return this.getProduct(orgId, id);
  }
  addComponent(orgId: string, productId: string, input: unknown, actor: Actor) {
    this.getProduct(orgId, productId);
    const c = Component.parse({ ...(input as object), id: newId('cmp') });
    this.db.prepare('INSERT INTO components (id, org_id, product_id, json) VALUES (?, ?, ?, ?)').run(c.id, orgId, productId, JSON.stringify(c));
    this.audit(orgId, actor.email, 'component.create', c.id, { productId, kind: c.kind });
    return c;
  }
  addComponentLink(orgId: string, productId: string, input: unknown, actor: Actor) {
    const p = this.getProduct(orgId, productId);
    const l = ComponentLink.parse({ ...(input as object), id: newId('lnk') });
    const ids = new Set(p.components.map((c) => c.id));
    if (!ids.has(l.from) || !ids.has(l.to)) throw invalid('link endpoints must be components of this product');
    this.db.prepare('INSERT INTO component_links (id, org_id, product_id, json) VALUES (?, ?, ?, ?)').run(l.id, orgId, productId, JSON.stringify(l));
    this.audit(orgId, actor.email, 'component_link.create', l.id, { productId });
    return l;
  }
  listQuestions(orgId: string, productId: string) {
    this.getProduct(orgId, productId);
    return (this.db.prepare('SELECT * FROM questions WHERE org_id = ? AND product_id = ? ORDER BY status DESC, fact').all(orgId, productId) as Row[]).map((r) => ({ ...j<Question>(r.json), status: String(r.status), answer: r.answer_json ? j(r.answer_json) : null }));
  }
  /** Writes an answer into the product profile (validated) and closes the question. */
  answerQuestion(orgId: string, productId: string, fact: string, value: unknown, actor: Actor) {
    const p = this.getProduct(orgId, productId);
    const profile = structuredClone(p.profile) as unknown as Record<string, unknown>;
    const parts = fact.split('.');
    if (!parts.every((x) => /^[A-Za-z0-9]+$/.test(x))) throw invalid('invalid fact path');
    let cur = profile;
    for (const k of parts.slice(0, -1)) {
      if (typeof cur[k] !== 'object' || cur[k] === null) throw invalid(`unknown fact ${fact}`);
      cur = cur[k] as Record<string, unknown>;
    }
    if (!(parts.at(-1)! in cur)) throw invalid(`unknown fact ${fact}`);
    cur[parts.at(-1)!] = value;
    if (fact === 'markets.served') (profile.markets as Record<string, unknown>).completeness = 'complete';
    const parsed = ProductProfile.safeParse(profile);
    if (!parsed.success) throw invalid(`answer rejected: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    tx(this.db, () => {
      this.db.prepare('UPDATE products SET profile_json = ?, updated_at = ? WHERE org_id = ? AND id = ?').run(JSON.stringify(parsed.data), nowIso(), orgId, productId);
      this.db.prepare("UPDATE questions SET status = 'answered', answer_json = ?, answered_by = ?, updated_at = ? WHERE org_id = ? AND product_id = ? AND fact = ?").run(JSON.stringify(value), actor.email, nowIso(), orgId, productId, fact);
      this.audit(orgId, actor.email, 'question.answer', `${productId}:${fact}`, { value });
    });
    return this.getProduct(orgId, productId);
  }

  // ------------------------------------------------------------ rule registry
  activeRules(): LoadedRule[] {
    return (this.db.prepare("SELECT * FROM rule_versions WHERE state = 'active' ORDER BY rule_id").all() as Row[]).map((r) => ({ rule: Rule.parse(j(r.rule_json)), packId: String(r.pack_id), contentHash: String(r.content_hash), versionId: String(r.id) }) as LoadedRule & { versionId: string });
  }
  rulesByVersionIds(ids: string[]): LoadedRule[] {
    const stmt = this.db.prepare('SELECT * FROM rule_versions WHERE id = ?');
    return ids.map((id) => {
      const r = stmt.get(id) as Row | undefined;
      if (!r) throw new Error(`pinned rule version ${id} missing`);
      return { rule: Rule.parse(j(r.rule_json)), packId: String(r.pack_id), contentHash: String(r.content_hash) };
    });
  }
  listRules(filter: { jurisdiction?: string; family?: string; category?: string; state?: string } = {}) {
    return (this.db.prepare('SELECT id, rule_id, version, pack_id, content_hash, rule_json, state, activated_at FROM rule_versions WHERE state = ? ORDER BY rule_id').all(filter.state ?? 'active') as Row[])
      .map((r) => ({ versionId: String(r.id), packId: String(r.pack_id), state: String(r.state), contentHash: String(r.content_hash), activatedAt: r.activated_at, rule: j<Rule>(r.rule_json) }))
      .map((x) => ({ ...x, standing: requirementStanding(x.rule) }))
      .filter((x) => (!filter.jurisdiction || x.rule.jurisdiction === filter.jurisdiction) && (!filter.family || x.rule.checkFamily === filter.family) && (!filter.category || x.rule.category === filter.category));
  }
  ruleHistory(ruleId: string) {
    return (this.db.prepare('SELECT id, version, state, content_hash, created_at, activated_at, proposal_id FROM rule_versions WHERE rule_id = ? ORDER BY version DESC, created_at DESC').all(ruleId) as Row[]);
  }

  /**
   * Imports rule packs. An empty registry is bootstrapped (recorded in the platform audit log).
   * Otherwise, any change creates a pending proposal with diff + impact; nothing is activated.
   */
  syncRulePacks(dir: string, actor: string): { bootstrap: boolean; proposalId: string | null; changes: number; errors: string[] } {
    const loaded = loadRulePacks(dir);
    if (loaded.errors.length) return { bootstrap: false, proposalId: null, changes: 0, errors: loaded.errors };
    const active = this.activeRules();
    if (!active.length) {
      tx(this.db, () => {
        for (const r of loaded.rules) {
          this.db.prepare("INSERT INTO rule_versions (id, rule_id, version, pack_id, content_hash, rule_json, state, created_at, activated_at) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)").run(newId('rv'), r.rule.id, r.rule.version, r.packId, r.contentHash, JSON.stringify(r.rule), nowIso(), nowIso());
        }
        this.audit(PLATFORM_ORG, actor, 'registry.bootstrap', dir.split('/').slice(-1)[0], { rules: loaded.rules.length, packs: loaded.packs.map((p) => `${p.id}@${p.version}`) });
      });
      return { bootstrap: true, proposalId: null, changes: loaded.rules.length, errors: [] };
    }
    const pending = this.db.prepare("SELECT id FROM rule_proposals WHERE status = 'pending'").all() as Row[];
    const activeMap = new Map(active.map((a) => [a.rule.id, a]));
    const changes = computeRuleChanges(activeMap, loaded.rules);
    if (!changes.length) return { bootstrap: false, proposalId: null, changes: 0, errors: [] };
    const hashes = canonicalJson(changes.map((c) => [c.ruleId, c.toHash]));
    for (const p of pending) {
      const existing = this.db.prepare('SELECT changes_json FROM rule_proposals WHERE id = ?').get(p.id) as Row;
      if (canonicalJson(j<RuleChange[]>(existing.changes_json).map((c) => [c.ruleId, c.toHash])) === hashes) return { bootstrap: false, proposalId: String(p.id), changes: changes.length, errors: [] };
    }
    const proposalId = newId('rcp');
    const impact = this.impactOf(changes);
    tx(this.db, () => {
      this.db.prepare("INSERT INTO rule_proposals (id, created_at, created_by, status, source, changes_json, impact_json) VALUES (?, ?, ?, 'pending', ?, ?, ?)").run(proposalId, nowIso(), actor, 'rulepacks', JSON.stringify(changes), JSON.stringify(impact));
      for (const c of changes) {
        if (c.kind === 'removed') continue;
        const inc = loaded.rules.find((r) => r.rule.id === c.ruleId)!;
        this.db.prepare("INSERT INTO rule_versions (id, rule_id, version, pack_id, content_hash, rule_json, state, created_at, proposal_id) VALUES (?, ?, ?, ?, ?, ?, 'proposed', ?, ?)").run(newId('rv'), inc.rule.id, inc.rule.version, inc.packId, inc.contentHash, JSON.stringify(inc.rule), nowIso(), proposalId);
      }
      this.audit(PLATFORM_ORG, actor, 'registry.proposal.create', proposalId, { changes: changes.map((c) => `${c.kind}:${c.ruleId}`) });
    });
    return { bootstrap: false, proposalId, changes: changes.length, errors: [] };
  }

  private impactOf(changes: RuleChange[]) {
    const affected: Record<string, { assessments: number; organizations: number; products: number; materialChange: boolean }> = {};
    for (const c of changes) {
      if (!c.fromHash) {
        affected[c.ruleId] = { assessments: 0, organizations: 0, products: 0, materialChange: true };
        continue;
      }
      const ver = this.db.prepare("SELECT id FROM rule_versions WHERE rule_id = ? AND state = 'active'").get(c.ruleId) as Row | undefined;
      const rows = ver ? (this.db.prepare('SELECT org_id, product_id FROM assessments WHERE rule_pins_json LIKE ?').all(`%"${ver.id}"%`) as Row[]) : [];
      affected[c.ruleId] = { assessments: rows.length, organizations: new Set(rows.map((r) => r.org_id)).size, products: new Set(rows.map((r) => r.product_id)).size, materialChange: c.material };
    }
    return { generatedAt: nowIso(), summary: `${changes.length} rule change(s); ${Object.values(affected).reduce((a, b) => a + b.assessments, 0)} pinned assessment(s) would become eligible for reassessment.`, rules: affected, note: 'Existing reports remain pinned to their original rule versions and are not rewritten.' };
  }

  listProposals() {
    return (this.db.prepare('SELECT * FROM rule_proposals ORDER BY created_at DESC').all() as Row[]).map((r) => ({ id: String(r.id), createdAt: r.created_at, createdBy: r.created_by, status: r.status, source: r.source, changes: j<RuleChange[]>(r.changes_json), impact: j(r.impact_json), decidedBy: r.decided_by, decidedAt: r.decided_at, note: r.note }));
  }

  decideProposal(id: string, decision: 'approve' | 'reject', actor: string, note = ''): { status: string; reassessmentEligible: number } {
    const p = this.db.prepare('SELECT * FROM rule_proposals WHERE id = ?').get(id) as Row | undefined;
    if (!p) throw notFound('proposal');
    if (p.status !== 'pending') throw conflict(`proposal already ${p.status}`);
    const changes = j<RuleChange[]>(p.changes_json);
    if (decision === 'approve' && changes.some((c) => c.warnings.some((w) => w.includes('version did not increase')))) {
      throw conflict('proposal contains content changes without a version bump; fix the pack and re-sync');
    }
    let eligible = 0;
    tx(this.db, () => {
      if (decision === 'reject') {
        this.db.prepare("UPDATE rule_versions SET state = 'rejected' WHERE proposal_id = ?").run(id);
      } else {
        for (const c of changes) {
          const old = this.db.prepare("SELECT id FROM rule_versions WHERE rule_id = ? AND state = 'active'").get(c.ruleId) as Row | undefined;
          if (old) {
            this.db.prepare("UPDATE rule_versions SET state = 'superseded' WHERE id = ?").run(old.id);
            const r = this.db.prepare("UPDATE assessments SET reassessment_eligible = 1, reassessment_reason = COALESCE(reassessment_reason || '; ', '') || ? WHERE rule_pins_json LIKE ? AND status = 'completed'").run(`${c.ruleId} changed (${c.kind}, proposal ${id})`, `%"${old.id}"%`);
            eligible += Number(r.changes);
          }
          if (c.kind !== 'removed') this.db.prepare("UPDATE rule_versions SET state = 'active', activated_at = ? WHERE proposal_id = ? AND rule_id = ?").run(nowIso(), id, c.ruleId);
        }
      }
      this.db.prepare('UPDATE rule_proposals SET status = ?, decided_by = ?, decided_at = ?, note = ? WHERE id = ?').run(decision === 'approve' ? 'approved' : 'rejected', actor, nowIso(), note.slice(0, 2000), id);
      this.audit(PLATFORM_ORG, actor, `registry.proposal.${decision}`, id, { changes: changes.length, reassessmentEligible: eligible });
    });
    return { status: decision === 'approve' ? 'approved' : 'rejected', reassessmentEligible: eligible };
  }

  // ------------------------------------------------------------ assessments
  createAssessment(orgId: string, productId: string, scopeInput: unknown, actor: Actor, env: { allowPrivateTargets: boolean; repoRoots: string[] }, runnerId = 'embedded') {
    this.getProduct(orgId, productId);
    const parsed = AssessmentScope.safeParse(scopeInput ?? {});
    if (!parsed.success) throw invalid(`scope: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    const scope = parsed.data;
    if (!scope.website && !scope.repository && !scope.storage.length) throw invalid('scope must include a website, repository or storage target (manual-only assessments: add a website or repository later)');
    if (runnerId === 'embedded') {
      if (scope.allowPrivateNetwork && !env.allowPrivateTargets) throw new HttpError(403, 'private_targets_disabled', 'This deployment does not permit private-network targets');
      if (scope.repository && !env.repoRoots.length) throw new HttpError(403, 'repository_disabled', 'Repository inspection requires LEGISLATOR_REPO_ROOTS to be configured, or a desktop/standalone runner with repository access');
    } else {
      // Remote runner: it must belong to this organization and declare the needed capabilities.
      // The runner enforces its own allowed roots and network policy again before scanning.
      const r = this.getRunner(orgId, runnerId);
      if (r.revoked) throw conflict('runner is revoked');
      const caps = r.capabilities;
      if (scope.website && !caps.website) throw invalid(`runner "${r.name}" does not support website scans`);
      if (scope.repository && !caps.repository) throw invalid(`runner "${r.name}" does not support repository inspection`);
      if (scope.storage.length && !caps.storage) throw invalid(`runner "${r.name}" does not support storage probes`);
      if (scope.allowPrivateNetwork && !caps.privateTargets) throw new HttpError(403, 'private_targets_disabled', `runner "${r.name}" does not permit private-network targets`);
    }
    const pins = (this.activeRules() as Array<LoadedRule & { versionId: string }>).map((r) => r.versionId);
    if (!pins.length) throw conflict('rule registry is empty; sync rule packs first');
    const id = newId('asm');
    this.db.prepare("INSERT INTO assessments (id, org_id, product_id, status, scope_json, environment, build_json, rule_pins_json, created_by, created_at, runner_target) VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?)").run(id, orgId, productId, JSON.stringify(scope), scope.environment, JSON.stringify(scope.build), JSON.stringify(pins), actor.email, nowIso(), runnerId);
    this.audit(orgId, actor.email, 'assessment.create', id, { productId, environment: scope.environment, runner: runnerId, targets: { website: scope.website?.startUrls, repository: !!scope.repository, storage: scope.storage.map((s) => s.name) } });
    return this.getAssessment(orgId, id);
  }
  getAssessmentRow(orgId: string, id: string): Row {
    const r = this.db.prepare('SELECT * FROM assessments WHERE org_id = ? AND id = ?').get(orgId, id) as Row | undefined;
    if (!r) throw notFound('assessment');
    return r;
  }
  getAssessment(orgId: string, id: string) {
    return this.assessmentRow(this.getAssessmentRow(orgId, id));
  }
  private assessmentRow(r: Row) {
    return {
      id: String(r.id),
      productId: String(r.product_id),
      status: String(r.status),
      environment: String(r.environment),
      scope: j<AssessmentScope>(r.scope_json),
      build: j<{ ref: string; commit: string; artifact: string }>(r.build_json),
      rulePins: j<string[]>(r.rule_pins_json).length,
      coverage: r.coverage_json ? j(r.coverage_json) : null,
      scan: r.scan_json ? j(r.scan_json) : null,
      progress: r.progress_json ? j(r.progress_json) : null,
      error: r.error ?? null,
      createdBy: r.created_by,
      createdAt: r.created_at,
      startedAt: r.started_at ?? null,
      finishedAt: r.finished_at ?? null,
      reassessmentEligible: !!r.reassessment_eligible,
      reassessmentReason: r.reassessment_reason ?? null,
      /** 'embedded' (server's own runner) or the id of a registered standalone/desktop runner. */
      runnerTarget: String(r.runner_target ?? 'embedded'),
      /** The runner that actually executed the assessment (null until claimed). */
      runner: r.runner_json ? j<RunnerInfo>(r.runner_json) : null,
      cancelRequested: !!r.cancel_requested,
    };
  }
  setRunnerInfo(orgId: string, id: string, info: RunnerInfo) {
    this.db.prepare('UPDATE assessments SET runner_json = ? WHERE id = ? AND org_id = ?').run(JSON.stringify(info), id, orgId);
  }
  embeddedRunnerInfo(label: string): RunnerInfo {
    return { id: 'embedded', name: 'Server runner (embedded)', kind: 'embedded', platform: process.platform, arch: process.arch, version: APP_VERSION, label };
  }

  // ------------------------------------------------------------ runners
  registerRunner(orgId: string, input: unknown, actor: Actor) {
    const p = z.object({ name: z.string().min(2).max(80), kind: RunnerKind.exclude(['embedded']), label: z.string().max(80).default(''), capabilities: RunnerCapabilities.default({ website: true, repository: false, storage: true, privateTargets: false }) }).safeParse(input ?? {});
    if (!p.success) throw invalid(`runner: ${p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    const id = newId('rnr');
    const token = newToken().replace('lgt_', 'lgr_');
    this.db.prepare('INSERT INTO runners (id, org_id, name, kind, label, capabilities_json, token_hash, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, orgId, p.data.name, p.data.kind, p.data.label, JSON.stringify(p.data.capabilities), hashToken(token), actor.email, nowIso());
    this.audit(orgId, actor.email, 'runner.register', id, { name: p.data.name, kind: p.data.kind, capabilities: p.data.capabilities });
    return { runner: this.getRunner(orgId, id), token, note: 'The runner token is shown once. Store it in platform-protected storage or a secret manager; never in source control.' };
  }
  private runnerRow(r: Row) {
    const lastSeen = r.last_seen_at ? String(r.last_seen_at) : null;
    return {
      id: String(r.id),
      name: String(r.name),
      kind: String(r.kind) as RunnerKind,
      label: String(r.label),
      capabilities: RunnerCapabilities.parse(j(r.capabilities_json)),
      platform: String(r.platform),
      arch: String(r.arch),
      version: String(r.version),
      createdBy: String(r.created_by),
      createdAt: String(r.created_at),
      lastSeenAt: lastSeen,
      online: !!lastSeen && Date.now() - Date.parse(lastSeen) < 60_000,
      revoked: !!r.revoked,
    };
  }
  getRunner(orgId: string, id: string) {
    const r = this.db.prepare('SELECT * FROM runners WHERE org_id = ? AND id = ?').get(orgId, id) as Row | undefined;
    if (!r) throw notFound('runner');
    return this.runnerRow(r);
  }
  listRunners(orgId: string) {
    return (this.db.prepare('SELECT * FROM runners WHERE org_id = ? ORDER BY created_at').all(orgId) as Row[]).map((r) => this.runnerRow(r));
  }
  revokeRunner(orgId: string, id: string, actor: Actor) {
    this.getRunner(orgId, id);
    this.db.prepare('UPDATE runners SET revoked = 1 WHERE id = ? AND org_id = ?').run(id, orgId);
    this.db.prepare("UPDATE assessments SET status = 'cancelled', finished_at = ?, error = 'runner revoked' WHERE runner_target = ? AND org_id = ? AND status = 'queued'").run(nowIso(), id, orgId);
    this.audit(orgId, actor.email, 'runner.revoke', id);
  }
  /** Resolves a runner token. Runner tokens never authenticate as a user. */
  resolveRunnerToken(token: string): { orgId: string; runnerId: string } | null {
    if (!token.startsWith('lgr_')) return null;
    const r = this.db.prepare('SELECT id, org_id FROM runners WHERE token_hash = ? AND revoked = 0').get(hashToken(token)) as Row | undefined;
    return r ? { orgId: String(r.org_id), runnerId: String(r.id) } : null;
  }
  runnerHeartbeat(orgId: string, runnerId: string, info: { platform: string; arch: string; version: string }) {
    this.db.prepare('UPDATE runners SET last_seen_at = ?, platform = ?, arch = ?, version = ? WHERE id = ? AND org_id = ?').run(nowIso(), info.platform.slice(0, 40), info.arch.slice(0, 40), info.version.slice(0, 40), runnerId, orgId);
    return this.getRunner(orgId, runnerId);
  }
  /** Claims the oldest queued job for this runner (or reclaims its own stale job after a restart). */
  claimJob(orgId: string, runnerId: string): RunnerJob | null {
    const runner = this.getRunner(orgId, runnerId);
    const stale = new Date(Date.now() - 10 * 60_000).toISOString();
    const row = this.db.prepare("SELECT * FROM assessments WHERE org_id = ? AND runner_target = ? AND (status = 'queued' OR (status = 'running' AND claimed_at < ?)) ORDER BY created_at LIMIT 1").get(orgId, runnerId, stale) as Row | undefined;
    if (!row) return null;
    const info: RunnerInfo = { id: runner.id, name: runner.name, kind: runner.kind, platform: runner.platform, arch: runner.arch, version: runner.version, label: runner.label };
    const res = this.db.prepare("UPDATE assessments SET status = 'running', started_at = COALESCE(started_at, ?), claimed_at = ?, runner_json = ?, progress_json = ? WHERE id = ? AND status IN ('queued', 'running')").run(nowIso(), nowIso(), JSON.stringify(info), JSON.stringify({ phase: 'claimed', runner: runner.name }), row.id);
    if (!res.changes) return null;
    this.audit(orgId, `runner:${runner.id}`, 'assessment.claim', String(row.id), { runner: runner.name });
    return { schemaVersion: RUNNER_JOB_SCHEMA_VERSION, jobId: String(row.id), assessmentId: String(row.id), productId: String(row.product_id), environment: String(row.environment), scope: AssessmentScope.parse(j(row.scope_json)), issuedAt: nowIso() };
  }
  /** Records progress from a remote runner; the response tells the runner whether to stop. */
  runnerProgress(orgId: string, runnerId: string, jobId: string, progress: unknown): { cancelRequested: boolean } {
    const row = this.remoteJob(orgId, runnerId, jobId);
    this.db.prepare('UPDATE assessments SET progress_json = ?, claimed_at = ? WHERE id = ?').run(JSON.stringify(redactValue(progress).value ?? {}).slice(0, 4000), nowIso(), jobId);
    return { cancelRequested: !!row.cancel_requested };
  }
  remoteJob(orgId: string, runnerId: string, jobId: string): Row {
    const row = this.db.prepare("SELECT * FROM assessments WHERE id = ? AND org_id = ? AND runner_target = ?").get(jobId, orgId, runnerId) as Row | undefined;
    if (!row) throw notFound('job');
    if (row.status !== 'running') throw conflict(`job is ${row.status}`);
    return row;
  }
  /** Cancels a job. Queued jobs stop immediately; running remote jobs are told to stop at their next progress report. */
  requestCancel(orgId: string, id: string): 'cancelled' | 'requested' | 'not_running' {
    const a = this.getAssessmentRow(orgId, id);
    if (a.status === 'queued' && a.runner_target !== 'embedded') {
      this.setAssessmentState(orgId, id, { status: 'cancelled', finished: true });
      return 'cancelled';
    }
    if (a.status === 'running' && a.runner_target !== 'embedded') {
      this.db.prepare('UPDATE assessments SET cancel_requested = 1 WHERE id = ?').run(id);
      return 'requested';
    }
    return 'not_running';
  }
  listAssessments(orgId: string, productId?: string) {
    const rows = productId
      ? this.db.prepare('SELECT * FROM assessments WHERE org_id = ? AND product_id = ? ORDER BY created_at DESC').all(orgId, productId)
      : this.db.prepare('SELECT * FROM assessments WHERE org_id = ? ORDER BY created_at DESC').all(orgId);
    return (rows as Row[]).map((r) => this.assessmentRow(r));
  }
  setAssessmentState(orgId: string, id: string, fields: { status?: string; progress?: unknown; error?: string | null; started?: boolean; finished?: boolean }) {
    const r = this.getAssessmentRow(orgId, id);
    this.db.prepare('UPDATE assessments SET status = ?, progress_json = ?, error = ?, started_at = ?, finished_at = ? WHERE id = ?').run(
      fields.status ?? String(r.status),
      fields.progress !== undefined ? JSON.stringify(fields.progress) : (r.progress_json as string | null),
      fields.error !== undefined ? fields.error : (r.error as string | null),
      fields.started ? nowIso() : (r.started_at as string | null),
      fields.finished ? nowIso() : (r.finished_at as string | null),
      id,
    );
    // A new run starts a fresh execution record (runner, claim, cancellation).
    if (fields.status === 'queued') this.db.prepare('UPDATE assessments SET runner_json = NULL, claimed_at = NULL, cancel_requested = 0, started_at = NULL, finished_at = NULL WHERE id = ?').run(id);
  }

  manualResults(orgId: string, assessmentId: string): ManualResult[] {
    return (this.db.prepare("SELECT json, result_json, completed_by, completed_at FROM review_tasks WHERE org_id = ? AND assessment_id = ? AND status = 'completed'").all(orgId, assessmentId) as Row[])
      .map((r) => ({ task: j<ReviewTask>(r.json), res: j<z.infer<typeof ManualResultInput>>(r.result_json) , by: String(r.completed_by), at: String(r.completed_at) }))
      .filter((x) => x.task.checkId.startsWith('manual.'))
      .map((x) => ({ checkId: x.task.checkId, result: x.res.result, summary: x.res.summary, reviewer: x.by, recordedAt: x.at, evidenceNote: x.res.evidenceNote, answers: x.res.answers }));
  }

  /** Stores redacted inputs, evaluates against pinned rules, and persists results (idempotent). */
  saveInputsAndEvaluate(orgId: string, assessmentId: string, inputs: InspectionInputs | null, scan: ScanSummary | null, profileSnapshot?: ProductProfile): EvaluationResult {
    const row = this.getAssessmentRow(orgId, assessmentId);
    const product = this.getProduct(orgId, String(row.product_id));
    const secrets = this.allSecretValues(orgId);
    if (inputs) {
      const redacted = redactValue(inputs, secrets).value;
      this.db.prepare('UPDATE assessments SET inputs_json = ?, scan_json = ?, profile_json = ? WHERE id = ?').run(JSON.stringify(redacted), JSON.stringify(redactValue(scan, secrets).value), JSON.stringify(profileSnapshot ?? product.profile), assessmentId);
    }
    const fresh = this.getAssessmentRow(orgId, assessmentId);
    const storedInputs = fresh.inputs_json ? j<InspectionInputs>(fresh.inputs_json) : {};
    storedInputs.manual = this.manualResults(orgId, assessmentId);
    const profile = fresh.profile_json ? parseProfile(j(fresh.profile_json)) : product.profile;
    const rules = this.rulesByVersionIds(j<string[]>(fresh.rule_pins_json));
    const scope = j<AssessmentScope>(fresh.scope_json);
    const build = { ...scope.build };
    if (!build.commit && storedInputs.repository?.commit) build.commit = storedInputs.repository.commit;
    const evaluation = evaluate({ assessmentId, productName: product.name, environment: scope.environment, build, profile, rules, inputs: storedInputs, evaluatedAt: nowIso(), secrets });
    this.persistEvaluation(orgId, assessmentId, String(row.product_id), evaluation, build);
    return evaluation;
  }

  private persistEvaluation(orgId: string, assessmentId: string, productId: string, ev: EvaluationResult, build: { ref: string; commit: string; artifact: string }) {
    const retention = new Date(Date.now() + this.evidenceRetentionDays * 86400_000).toISOString();
    tx(this.db, () => {
      this.db.prepare('UPDATE assessments SET coverage_json = ?, applicability_json = ?, questions_json = ?, build_json = ? WHERE id = ?').run(JSON.stringify(ev.coverage), JSON.stringify(ev.applicability), JSON.stringify(ev.questions), JSON.stringify(build), assessmentId);
      this.db.prepare('DELETE FROM observations WHERE assessment_id = ?').run(assessmentId);
      for (const o of ev.observations) this.db.prepare('INSERT INTO observations (id, org_id, assessment_id, json, result, fingerprint) VALUES (?, ?, ?, ?, ?, ?)').run(o.id, orgId, assessmentId, JSON.stringify(o), o.result, o.fingerprint);
      for (const e of ev.evidence) {
        const ex = this.db.prepare('SELECT purged FROM evidence WHERE id = ?').get(e.id) as Row | undefined;
        if (ex?.purged) continue; // purged evidence is never resurrected
        this.db.prepare('INSERT OR REPLACE INTO evidence (id, org_id, assessment_id, json, retention_until, purged) VALUES (?, ?, ?, ?, ?, 0)').run(e.id, orgId, assessmentId, JSON.stringify(e), retention);
      }
      const newIds = new Set(ev.findings.map((f) => f.id));
      // Findings no longer produced (e.g. after a human-attested pass) are resolved, not deleted.
      for (const old of this.db.prepare('SELECT id, review_state FROM findings WHERE assessment_id = ?').all(assessmentId) as Row[]) {
        if (!newIds.has(String(old.id)) && old.review_state !== 'verified_fixed') {
          this.setFindingState(orgId, String(old.id), 'verified_fixed', 'system', 'Check no longer fails on re-evaluation');
        }
      }
      for (const f of ev.findings) {
        const ex = this.db.prepare('SELECT json, review_state, owner, category FROM findings WHERE id = ?').get(f.id) as Row | undefined;
        if (ex) {
          // Preserve human triage and legal outcomes across re-evaluation.
          const prev = j<Finding>(ex.json);
          const merged: Finding = { ...f, owner: String(ex.owner), reviewState: ex.review_state as Finding['reviewState'], category: prev.category === 'confirmed_violation' ? 'confirmed_violation' : f.category };
          this.db.prepare('UPDATE findings SET json = ?, category = ?, severity = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(merged), merged.category, merged.severity, nowIso(), f.id);
          continue;
        }
        // Regression detection: same fingerprint previously verified fixed for this product.
        const fixed = this.db.prepare("SELECT id FROM findings WHERE product_id = ? AND fingerprint = ? AND review_state = 'verified_fixed' AND assessment_id != ? LIMIT 1").get(productId, f.fingerprint, assessmentId) as Row | undefined;
        const state = fixed ? 'regressed' : 'open';
        const stored: Finding = { ...f, reviewState: state };
        this.db.prepare('INSERT INTO findings (id, org_id, assessment_id, product_id, json, category, severity, review_state, owner, fingerprint, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(f.id, orgId, assessmentId, productId, JSON.stringify(stored), f.category, f.severity, state, '', f.fingerprint, nowIso());
        this.findingEvent(orgId, f.id, 'system', 'created', { category: f.category, regressedFrom: fixed?.id ?? null });
      }
      for (const t of ev.reviewTasks) {
        const ex = this.db.prepare('SELECT id FROM review_tasks WHERE id = ?').get(t.id);
        if (!ex) this.db.prepare("INSERT INTO review_tasks (id, org_id, assessment_id, json, status) VALUES (?, ?, ?, ?, 'open')").run(t.id, orgId, assessmentId, JSON.stringify(t));
      }
      for (const q of ev.questions) {
        const ex = this.db.prepare('SELECT status FROM questions WHERE product_id = ? AND fact = ?').get(productId, q.fact) as Row | undefined;
        if (!ex) this.db.prepare("INSERT INTO questions (org_id, product_id, fact, json, status, updated_at) VALUES (?, ?, ?, ?, 'open', ?)").run(orgId, productId, q.fact, JSON.stringify(q), nowIso());
        else this.db.prepare("UPDATE questions SET json = ?, status = CASE WHEN status = 'answered' THEN 'reopened' ELSE status END, updated_at = ? WHERE product_id = ? AND fact = ?").run(JSON.stringify(q), nowIso(), productId, q.fact);
      }
    });
  }

  /** Retesting: open findings of earlier assessments whose fingerprint now passes become verified_fixed. */
  reconcileRetest(orgId: string, assessmentId: string): { fixed: string[]; regressed: string[] } {
    const row = this.getAssessmentRow(orgId, assessmentId);
    const passed = new Set((this.db.prepare("SELECT fingerprint FROM observations WHERE assessment_id = ? AND result = 'passed'").all(assessmentId) as Row[]).map((r) => String(r.fingerprint)));
    const fixed: string[] = [];
    for (const f of this.db.prepare("SELECT id, fingerprint FROM findings WHERE org_id = ? AND product_id = ? AND assessment_id != ? AND review_state IN ('open','in_review','accepted','remediation_in_progress','retest_pending','regressed')").all(orgId, row.product_id, assessmentId) as Row[]) {
      if (passed.has(String(f.fingerprint))) {
        this.setFindingState(orgId, String(f.id), 'verified_fixed', 'system', `Retest passed in assessment ${assessmentId}`);
        fixed.push(String(f.id));
      }
    }
    const regressed = (this.db.prepare("SELECT id FROM findings WHERE assessment_id = ? AND review_state = 'regressed'").all(assessmentId) as Row[]).map((r) => String(r.id));
    return { fixed, regressed };
  }

  report(orgId: string, assessmentId: string, orgName: string): Report {
    const row = this.getAssessmentRow(orgId, assessmentId);
    const product = this.getProduct(orgId, String(row.product_id));
    const rules = this.rulesByVersionIds(j<string[]>(row.rule_pins_json));
    const observations = (this.db.prepare('SELECT json FROM observations WHERE assessment_id = ? AND org_id = ?').all(assessmentId, orgId) as Row[]).map((r) => j<Observation>(r.json));
    const findings = this.listFindings(orgId, { assessmentId });
    const reviewTasks = this.listReviewTasks(orgId, { assessmentId }).map((t) => ({ ...t.task, status: t.status as ReviewTask['status'] }));
    const evidence = (this.db.prepare('SELECT json FROM evidence WHERE assessment_id = ? AND org_id = ?').all(assessmentId, orgId) as Row[]).map((r) => j<Evidence>(r.json));
    return buildReport({
      organization: orgName,
      product: { id: product.id, name: product.name },
      assessment: { id: assessmentId, status: String(row.status), environment: String(row.environment), build: j(row.build_json), startedAt: (row.started_at as string) ?? null, finishedAt: (row.finished_at as string) ?? null, scope: j(row.scope_json), runner: row.runner_json ? j<RunnerInfo>(row.runner_json) : null },
      rules,
      evaluation: {
        applicability: row.applicability_json ? j(row.applicability_json) : [],
        questions: row.questions_json ? j(row.questions_json) : [],
        coverage: row.coverage_json ? j(row.coverage_json) : { byFamily: {}, totals: { passed: 0, failed: 0, inconclusive: 0, not_tested: 0, not_applicable: 0 }, rules: { applicable: 0, unknown: 0, not_applicable: 0 }, statement: 'Not evaluated yet.' },
        evidence,
        observations,
        findings,
        reviewTasks,
      },
      scan: row.scan_json ? j(row.scan_json) : { untrustedContentWarnings: [] },
      secrets: this.allSecretValues(orgId),
    });
  }

  // ------------------------------------------------------------ findings
  listFindings(orgId: string, f: { assessmentId?: string; productId?: string; state?: string } = {}): Finding[] {
    const clauses = ['org_id = ?'];
    const args: string[] = [orgId];
    if (f.assessmentId) (clauses.push('assessment_id = ?'), args.push(f.assessmentId));
    if (f.productId) (clauses.push('product_id = ?'), args.push(f.productId));
    if (f.state) (clauses.push('review_state = ?'), args.push(f.state));
    return (this.db.prepare(`SELECT json, review_state, owner, category FROM findings WHERE ${clauses.join(' AND ')} ORDER BY updated_at DESC`).all(...args) as Row[]).map((r) => ({ ...j<Finding>(r.json), reviewState: r.review_state as Finding['reviewState'], owner: String(r.owner), category: r.category as AssessmentCategory }));
  }
  getFinding(orgId: string, id: string) {
    const r = this.db.prepare('SELECT * FROM findings WHERE org_id = ? AND id = ?').get(orgId, id) as Row | undefined;
    if (!r) throw notFound('finding');
    const finding = { ...j<Finding>(r.json), reviewState: r.review_state as Finding['reviewState'], owner: String(r.owner), category: r.category as AssessmentCategory };
    return {
      finding,
      assessmentId: String(r.assessment_id),
      events: this.db.prepare('SELECT at, actor, action, data_json FROM finding_events WHERE finding_id = ? ORDER BY at').all(id).map((e) => ({ ...(e as Row), data: j((e as Row).data_json), data_json: undefined })),
      legalReviews: this.db.prepare('SELECT * FROM legal_reviews WHERE finding_id = ? ORDER BY reviewed_at').all(id),
      evidence: finding.evidenceIds.map((eid) => {
        const e = this.db.prepare('SELECT json, purged FROM evidence WHERE id = ? AND org_id = ?').get(eid, orgId) as Row | undefined;
        return e ? { ...j<Evidence>(e.json), purged: !!e.purged } : { id: eid, missing: true };
      }),
    };
  }
  private findingEvent(orgId: string, findingId: string, actor: string, action: string, data: unknown) {
    this.db.prepare('INSERT INTO finding_events (id, org_id, finding_id, at, actor, action, data_json) VALUES (?, ?, ?, ?, ?, ?, ?)').run(newId('fev'), orgId, findingId, nowIso(), actor, action, JSON.stringify(data));
  }
  private setFindingState(orgId: string, id: string, state: string, actor: string, note: string) {
    this.db.prepare('UPDATE findings SET review_state = ?, updated_at = ? WHERE id = ? AND org_id = ?').run(state, nowIso(), id, orgId);
    this.findingEvent(orgId, id, actor, 'state', { state, note });
  }
  updateFinding(orgId: string, id: string, input: Record<string, unknown>, actor: Actor) {
    // Notes are free text typed by people: redact before they reach the event history.
    const patch = input.note === undefined ? input : { ...input, note: redactValue(String(input.note).slice(0, 4000), this.allSecretValues(orgId)).value };
    const { finding } = this.getFinding(orgId, id);
    const allowed = new Set(['owner', 'reviewState', 'note']);
    for (const k of Object.keys(patch)) if (!allowed.has(k)) throw invalid(`field "${k}" cannot be changed here${k === 'category' ? ' (assessment category changes only through a recorded legal review)' : ''}`);
    if (patch.reviewState !== undefined) {
      const next = ReviewState.safeParse(patch.reviewState);
      if (!next.success) throw invalid('invalid reviewState');
      if (next.data === 'verified_fixed' || next.data === 'regressed') throw invalid(`${next.data} is set by retest results, not manually`);
      if (!ALLOWED_TRANSITIONS[finding.reviewState]?.includes(next.data)) throw conflict(`transition ${finding.reviewState} → ${next.data} not allowed`);
      this.setFindingState(orgId, id, next.data, actor.email, String(patch.note ?? ''));
    }
    if (patch.owner !== undefined) {
      this.db.prepare('UPDATE findings SET owner = ?, updated_at = ? WHERE id = ? AND org_id = ?').run(String(patch.owner).slice(0, 200), nowIso(), id, orgId);
      this.findingEvent(orgId, id, actor.email, 'owner', { owner: patch.owner });
    }
    this.audit(orgId, actor.email, 'finding.update', id, patch);
    return this.getFinding(orgId, id);
  }
  /** The only path to `confirmed_violation`: a recorded legal review by an authorized reviewer. */
  legalReview(orgId: string, id: string, input: unknown, actor: Actor) {
    const parsed = LegalReviewInput.safeParse(input);
    if (!parsed.success) throw invalid(`legal review: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    const { finding } = this.getFinding(orgId, id);
    const lr = parsed.data;
    tx(this.db, () => {
      this.db.prepare('INSERT INTO legal_reviews (id, org_id, finding_id, reviewer_id, determination, basis, reference, reviewed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(newId('lrv'), orgId, id, actor.userId, lr.determination, lr.basis, lr.reference, nowIso());
      if (lr.determination === 'confirmed_violation') {
        const updated = { ...finding, category: 'confirmed_violation' as const, categoryRationale: [...finding.categoryRationale, `Confirmed by authorized legal review (${actor.email}, ref ${lr.reference}).`] };
        this.db.prepare("UPDATE findings SET json = ?, category = 'confirmed_violation', review_state = 'accepted', updated_at = ? WHERE id = ?").run(JSON.stringify(updated), nowIso(), id);
      } else if (lr.determination === 'not_a_violation') {
        this.db.prepare("UPDATE findings SET review_state = 'dismissed', updated_at = ? WHERE id = ?").run(nowIso(), id);
      }
      this.findingEvent(orgId, id, actor.email, 'legal_review', { determination: lr.determination, reference: lr.reference });
      this.audit(orgId, actor.email, 'finding.legal_review', id, { determination: lr.determination, reference: lr.reference });
    });
    return this.getFinding(orgId, id);
  }

  // ------------------------------------------------------------ review tasks
  listReviewTasks(orgId: string, f: { assessmentId?: string; status?: string } = {}) {
    const clauses = ['org_id = ?'];
    const args: string[] = [orgId];
    if (f.assessmentId) (clauses.push('assessment_id = ?'), args.push(f.assessmentId));
    if (f.status) (clauses.push('status = ?'), args.push(f.status));
    return (this.db.prepare(`SELECT * FROM review_tasks WHERE ${clauses.join(' AND ')} ORDER BY id`).all(...args) as Row[]).map((r) => ({ id: String(r.id), assessmentId: String(r.assessment_id), task: j<ReviewTask>(r.json), status: String(r.status), assignee: String(r.assignee), result: r.result_json ? j(r.result_json) : null, completedBy: r.completed_by ?? null, completedAt: r.completed_at ?? null }));
  }
  completeReviewTask(orgId: string, id: string, input: unknown, actor: Actor) {
    const r = this.db.prepare('SELECT * FROM review_tasks WHERE org_id = ? AND id = ?').get(orgId, id) as Row | undefined;
    if (!r) throw notFound('review task');
    const parsed = ManualResultInput.safeParse(input);
    if (!parsed.success) throw invalid(`result: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    const clean = redactValue(parsed.data, this.allSecretValues(orgId)).value;
    this.db.prepare("UPDATE review_tasks SET status = 'completed', result_json = ?, completed_by = ?, completed_at = ? WHERE id = ?").run(JSON.stringify(clean), actor.email, nowIso(), id);
    this.audit(orgId, actor.email, 'review_task.complete', id, { result: clean.result });
    // Re-evaluate the assessment from stored inputs so the human-attested result flows into observations and findings.
    this.saveInputsAndEvaluate(orgId, String(r.assessment_id), null, null);
    return this.listReviewTasks(orgId, { assessmentId: String(r.assessment_id) }).find((t) => t.id === id);
  }

  // ------------------------------------------------------------ evidence
  getEvidence(orgId: string, id: string) {
    const r = this.db.prepare('SELECT json, purged, retention_until FROM evidence WHERE org_id = ? AND id = ?').get(orgId, id) as Row | undefined;
    if (!r) throw notFound('evidence');
    return { ...j<Evidence>(r.json), purged: !!r.purged, retentionUntil: r.retention_until };
  }
  purgeEvidence(orgId: string, id: string, actor: string, reason: string) {
    const e = this.getEvidence(orgId, id);
    const tombstone: Evidence = { ...e, data: { purged: true, reason }, summary: `[purged] ${e.summary}` };
    this.db.prepare('UPDATE evidence SET json = ?, purged = 1 WHERE id = ? AND org_id = ?').run(JSON.stringify(tombstone), id, orgId);
    this.audit(orgId, actor, 'evidence.purge', id, { reason });
  }
  /** Purges expired evidence: for one organization when requested by a user, for all when run by the scheduler. */
  runRetention(now = new Date(), orgId?: string): number {
    const scope = orgId ? ' AND org_id = ?' : '';
    const args = orgId ? [orgId] : [];
    const rows = this.db.prepare(`SELECT id, org_id FROM evidence WHERE purged = 0 AND retention_until < ?${scope}`).all(now.toISOString(), ...args) as Row[];
    for (const r of rows) this.purgeEvidence(String(r.org_id), String(r.id), 'system', 'retention period expired');
    // Stored raw inputs follow the same retention as evidence.
    this.db.prepare("UPDATE assessments SET inputs_json = NULL WHERE inputs_json IS NOT NULL AND finished_at < ?" + scope).run(new Date(now.getTime() - this.evidenceRetentionDays * 86400_000).toISOString(), ...args);
    return rows.length;
  }

  // ------------------------------------------------------------ secrets
  putSecret(orgId: string, name: string, value: string, scope: string, actor: string) {
    if (!/^[a-z0-9][a-z0-9._-]{1,63}$/.test(name)) throw invalid('secret name must be 2–64 chars [a-z0-9._-]');
    if (!value || value.length > 8192) throw invalid('secret value required (max 8192 chars)');
    const id = newId('sec');
    const sealed = this.box.seal(value, `${orgId}:${name}`);
    this.db.prepare('INSERT OR REPLACE INTO secrets (id, org_id, name, scope, ciphertext, iv, tag, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, orgId, name, scope.slice(0, 200), sealed.ciphertext, sealed.iv, sealed.tag, actor, nowIso());
    this.audit(orgId, actor, 'secret.put', name, { scope });
    return { id, name, scope };
  }
  listSecrets(orgId: string) {
    return this.db.prepare('SELECT id, name, scope, created_by, created_at FROM secrets WHERE org_id = ? ORDER BY name').all(orgId);
  }
  secretValue(orgId: string, id: string): string {
    const r = this.db.prepare('SELECT * FROM secrets WHERE org_id = ? AND id = ?').get(orgId, id) as Row | undefined;
    if (!r) throw notFound('secret');
    return this.box.open({ ciphertext: String(r.ciphertext), iv: String(r.iv), tag: String(r.tag) }, `${orgId}:${r.name}`);
  }
  allSecretValues(orgId: string): string[] {
    return (this.db.prepare('SELECT id FROM secrets WHERE org_id = ?').all(orgId) as Row[]).map((r) => this.secretValue(orgId, String(r.id)));
  }
  deleteSecret(orgId: string, id: string, actor: string) {
    const r = this.db.prepare('DELETE FROM secrets WHERE org_id = ? AND id = ?').run(orgId, id);
    if (!r.changes) throw notFound('secret');
    this.audit(orgId, actor, 'secret.delete', id);
  }

  // ------------------------------------------------------------ release gate
  setGatePolicy(orgId: string, productId: string, input: unknown, actor: Actor) {
    this.getProduct(orgId, productId);
    const p = GatePolicy.safeParse(input);
    if (!p.success) throw invalid('invalid gate policy');
    this.db.prepare('UPDATE products SET gate_policy_json = ? WHERE id = ? AND org_id = ?').run(JSON.stringify(p.data), productId, orgId);
    this.audit(orgId, actor.email, 'gate.policy', productId, p.data);
    return p.data;
  }
  addGateException(orgId: string, productId: string, input: unknown, actor: Actor) {
    this.getProduct(orgId, productId);
    const p = GateExceptionInput.safeParse(input);
    if (!p.success) throw invalid(`exception: ${p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    if (new Date(p.data.expiresAt) <= new Date()) throw invalid('expiresAt must be in the future');
    const id = newId('gex');
    this.db.prepare('INSERT INTO gate_exceptions (id, org_id, product_id, scope_json, owner, reason, expires_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, orgId, productId, JSON.stringify(p.data.scope), p.data.owner, p.data.reason, p.data.expiresAt, actor.email, nowIso());
    this.audit(orgId, actor.email, 'gate.exception.create', id, p.data);
    return { id, ...p.data };
  }
  listGateExceptions(orgId: string, productId: string) {
    return (this.db.prepare('SELECT * FROM gate_exceptions WHERE org_id = ? AND product_id = ? ORDER BY created_at DESC').all(orgId, productId) as Row[]).map((r) => ({ id: r.id, scope: j(r.scope_json), owner: r.owner, reason: r.reason, expiresAt: r.expires_at, revoked: !!r.revoked, expired: String(r.expires_at) <= nowIso() }));
  }
  evaluateGate(orgId: string, productId: string, build: { ref?: string; commit?: string }) {
    const product = this.getProduct(orgId, productId);
    const policy = product.gatePolicy;
    const candidates = this.listAssessments(orgId, productId).filter((a) => a.status === 'completed' && ((build.commit && a.build.commit === build.commit) || (build.ref && a.build.ref === build.ref)));
    if (!candidates.length) return { decision: 'no_assessment' as const, reason: 'No completed assessment is attached to this exact build. The Legislator has no observation for this build.', authority: GATE_AUTHORITY, policy, blockers: [], excepted: [] };
    const asm = candidates[0];
    const exceptions = this.listGateExceptions(orgId, productId).filter((e) => !e.revoked && !e.expired);
    const blockers: Array<{ id: string; title: string; category: string; severity: string; kind: 'legal' | 'technical'; basis: string }> = [];
    const excepted: Array<{ id: string; exceptionId: unknown; expiresAt: unknown; kind: string }> = [];
    const advisory: Array<{ id: string; title: string; category: string; reason: string }> = [];
    for (const f of this.listFindings(orgId, { assessmentId: asm.id })) {
      if (['dismissed', 'verified_fixed'].includes(f.reviewState)) continue;
      if (policy.onlyReviewed && !(f.reviewState === 'accepted' || f.category === 'confirmed_violation')) continue;
      const authoritative = f.requirements.filter((q) => q.authoritative && !GUIDANCE.has(q.sourceCategory)).map((q) => `${q.ruleId} v${q.ruleVersion}`);
      const sevOk = SEVERITY_RANK[f.severity as Severity] >= SEVERITY_RANK[policy.minSeverity];
      let kind: 'legal' | 'technical' | null = null;
      let basis = '';
      if (policy.blockCategories.includes(f.category as never) && sevOk) {
        if (f.category === 'confirmed_violation') {
          kind = 'legal';
          basis = 'Confirmed by a recorded legal review.';
        } else if (authoritative.length) {
          kind = 'legal';
          basis = `Authoritative (full-text verified) requirement(s): ${authoritative.join(', ')}.`;
        } else {
          advisory.push({ id: f.id, title: f.title, category: f.category, reason: 'No authoritative requirement: rules are guidance, draft, unverified or excerpt-only. Not a mandatory legal block.' });
        }
      }
      if (!kind && policy.technical.enabled && SEVERITY_RANK[f.severity as Severity] >= SEVERITY_RANK[policy.technical.minSeverity]) {
        kind = 'technical';
        basis = `Technical failure of ${f.checkId} at ${f.severity} severity. This is a security/operational block, not a legal verdict.`;
      }
      if (!kind) continue;
      const ex = exceptions.find((e) => {
        const sc = e.scope as { fingerprint?: string; ruleId?: string; checkId?: string };
        return (sc.fingerprint && sc.fingerprint === f.fingerprint) || (sc.checkId && sc.checkId === f.checkId) || (sc.ruleId && f.requirements.some((q) => q.ruleId === sc.ruleId));
      });
      if (ex) excepted.push({ id: f.id, exceptionId: ex.id, expiresAt: ex.expiresAt, kind });
      else blockers.push({ id: f.id, title: f.title, category: f.category, severity: f.severity, kind, basis });
    }
    const coverage = asm.coverage as { totals: { not_tested: number } } | null;
    const untested = coverage?.totals.not_tested ?? 0;
    const coverageBlock = policy.requireNoUntested && untested > 0;
    return {
      decision: blockers.length || coverageBlock ? ('blocked' as const) : ('pass' as const),
      reason: blockers.length ? `${blockers.length} blocking finding(s): ${blockers.filter((b) => b.kind === 'legal').length} legal, ${blockers.filter((b) => b.kind === 'technical').length} technical` : coverageBlock ? `${untested} check(s) not tested and the policy requires full coverage` : 'No blocking findings under the configured policy. This is not a compliance certification.',
      authority: GATE_AUTHORITY,
      assessmentId: asm.id,
      build: asm.build,
      policy,
      runner: asm.runner,
      blockers,
      excepted,
      advisory,
      coverage: asm.coverage,
    };
  }

  // ------------------------------------------------------------ webhooks (records; delivery in webhooks.ts)
  createWebhook(orgId: string, url: string, events: string[], actor: string) {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      throw invalid('invalid URL');
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw invalid('webhook URL must be http(s)');
    if (u.username || u.password) throw invalid('credentials in webhook URLs are not allowed');
    const signing = newToken().replace('lgt_', 'whsec_');
    const sec = this.putSecret(orgId, `webhook.${newId('w').slice(2, 10).toLowerCase()}`, signing, 'webhook-signing', actor);
    const id = newId('whk');
    this.db.prepare('INSERT INTO webhooks (id, org_id, url, events_json, secret_id, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, orgId, u.toString(), JSON.stringify(events), sec.id, nowIso());
    this.audit(orgId, actor, 'webhook.create', id, { url: u.origin, events });
    return { id, url: u.toString(), events, signingSecret: signing, note: 'The signing secret is shown once. Verify X-Legislator-Signature (HMAC-SHA256 of the raw body).' };
  }
  listWebhooks(orgId: string) {
    return (this.db.prepare('SELECT id, url, events_json, active, created_at FROM webhooks WHERE org_id = ?').all(orgId) as Row[]).map((r) => ({ id: r.id, url: r.url, events: j(r.events_json), active: !!r.active, createdAt: r.created_at }));
  }
  webhooksFor(orgId: string, event: string) {
    return (this.db.prepare('SELECT * FROM webhooks WHERE org_id = ? AND active = 1').all(orgId) as Row[]).filter((r) => {
      const ev = j<string[]>(r.events_json);
      return ev.includes(event) || ev.includes('*');
    });
  }
  recordDelivery(orgId: string, webhookId: string, event: string, payload: unknown, status: string, attempts: number, error: string | null) {
    this.db.prepare('INSERT INTO webhook_deliveries (id, org_id, webhook_id, event, payload_json, status, attempts, last_error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(newId('whd'), orgId, webhookId, event, JSON.stringify(payload), status, attempts, error, nowIso());
  }
  listDeliveries(orgId: string) {
    return this.db.prepare('SELECT id, webhook_id, event, status, attempts, last_error, created_at FROM webhook_deliveries WHERE org_id = ? ORDER BY created_at DESC LIMIT 100').all(orgId);
  }
}

export { ruleHash };
