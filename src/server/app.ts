/**
 * HTTP application: JSON API under /api/v1 plus the static dashboard.
 * The API is the single integration surface for the dashboard, CLI-to-server
 * use, HCG systems and a future macOS client.
 */
import http from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve, extname } from 'node:path';
import { openDb } from './db.ts';
import { HttpError, Service, notFound, invalid, type Actor } from './service.ts';
import { SecretBox, can, PERMISSION_MATRIX, ROLES, type Permission, type Role } from './security.ts';
import { LOOPBACK_HOSTS, type Config } from './config.ts';
import { JobRunner } from './jobs.ts';
import { Webhooks, WEBHOOK_EVENTS } from './webhooks.ts';
import { renderReportHtml } from '../core/report/html.ts';
import { CONNECTORS } from '../connectors/registry.ts';
import { ALL_CHECKS } from '../core/checks/index.ts';
import { FAMILY_TITLES, PRIMARY_FAMILIES } from '../core/schemas/common.ts';
import { jsonSchemas } from '../core/schemas/export.ts';
import { APP_NAME, APP_VERSION } from '../core/util.ts';
import { redactValue } from '../core/redact.ts';
import { AI_SAFETY_SCENARIOS } from '../core/checks/manual.ts';
import { RunnerResult } from '../core/schemas/runner.ts';
import { z } from 'zod';

interface Ctx {
  req: http.IncomingMessage;
  url: URL;
  params: Record<string, string>;
  body: unknown;
  user: { id: string; email: string; name: string; platformRole: string } | null;
  orgId: string | null;
  role: Role | null;
  /** Set for routes authenticated with a runner token (perm 'runner'). */
  runnerId: string | null;
  /** The presented user bearer token ('' when none). Never logged or returned. */
  token: string;
}
type Handler = (ctx: Ctx) => unknown | Promise<unknown>;
interface Route {
  method: string;
  pattern: RegExp;
  keys: string[];
  perm: Permission | 'public' | 'authenticated' | 'registry' | 'runner';
  handler: Handler;
  maxBody?: number;
}

const MAX_BODY = 1024 * 1024;
const WEB_DIR = resolve(import.meta.dirname, '../../dist/web');
const WEB_SRC_DIR = resolve(import.meta.dirname, '../web');

export interface App {
  server: http.Server;
  service: Service;
  jobs: JobRunner;
  config: Config;
  close(): Promise<void>;
}

export function createApp(config: Config): App {
  const db = openDb(config.dbPath);
  const service = new Service(db, new SecretBox(config.masterKey), { evidenceRetentionDays: config.evidenceRetentionDays });
  const hooks = new Webhooks(service, config.allowPrivateTargets);
  const jobs = new JobRunner(service, config, hooks);
  const routes: Route[] = [];
  const route = (method: string, path: string, perm: Route['perm'], handler: Handler, maxBody?: number) => {
    const keys: string[] = [];
    const pattern = new RegExp(`^${path.replace(/:([a-zA-Z]+)/g, (_m, k) => (keys.push(k), '([^/]+)'))}$`);
    routes.push({ method, pattern, keys, perm, handler, maxBody });
  };
  const actor = (c: Ctx): Actor => ({ userId: c.user!.id, email: c.user!.email });
  const org = (c: Ctx) => c.orgId!;
  const orgName = (c: Ctx) => String((db.prepare('SELECT name FROM orgs WHERE id = ?').get(c.orgId) as { name: string }).name);

  // ---------------------------------------------------------- meta & auth
  route('GET', '/api/v1/health', 'public', () => ({ ok: true, name: APP_NAME, version: APP_VERSION }));
  route('GET', '/api/v1/meta', 'public', () => ({
    name: APP_NAME,
    brand: 'The Legislator ★',
    endorsement: 'a Hakmi Capital Group production',
    version: APP_VERSION,
    authMode: config.authMode,
    environment: config.env,
    families: PRIMARY_FAMILIES.map((f) => ({ id: f, title: FAMILY_TITLES[f] })),
    roles: ROLES,
    permissions: PERMISSION_MATRIX,
    webhookEvents: WEBHOOK_EVENTS,
    capabilities: { privateTargets: config.allowPrivateTargets, repositoryInspection: config.repoRoots.length > 0, embeddedRunner: config.embeddedRunner },
    embeddedRunner: config.embeddedRunner ? service.embeddedRunnerInfo(config.runnerLabel) : null,
    developmentAuth: config.authMode === 'local-dev',
    developmentPasscodeRequired: config.authMode === 'local-dev' && !!config.devPasscode,
  }));
  const passcodeFailures = { count: 0, at: 0 };
  route('POST', '/api/v1/dev/login', 'public', (c) => {
    if (config.authMode !== 'local-dev') throw new HttpError(404, 'not_found', 'not found');
    if (config.devPasscode) {
      const digest = (v: string) => createHash('sha256').update(v).digest();
      const waiting = passcodeFailures.count >= 5 && Date.now() - passcodeFailures.at < 30_000;
      if (waiting) throw new HttpError(429, 'too_many_attempts', 'too many wrong passcodes; wait 30 seconds');
      if (!timingSafeEqual(digest(String((c.body as { passcode?: string })?.passcode ?? '')), digest(config.devPasscode))) {
        passcodeFailures.count++;
        passcodeFailures.at = Date.now();
        throw new HttpError(401, 'unauthorized', 'development passcode required');
      }
      passcodeFailures.count = 0;
    }
    const email = String((c.body as { email?: string })?.email ?? '');
    const u = service.userByEmail(email);
    if (!u) throw new HttpError(401, 'unauthorized', 'unknown development user');
    const token = service.issueToken(String(u.id), 'local-dev login', 8);
    for (const m of service.memberships(String(u.id))) service.audit(m.orgId, String(u.email), 'auth.dev_login', String(u.id));
    return { token, expiresInHours: 8, warning: 'Local development authentication. Not for production use.' };
  });
  route('GET', '/api/v1/dev/users', 'public', () => {
    if (config.authMode !== 'local-dev' || config.env === 'production') throw new HttpError(404, 'not_found', 'not found');
    return db.prepare('SELECT u.email, u.name, m.role, o.name AS org FROM users u JOIN memberships m ON m.user_id = u.id JOIN orgs o ON o.id = m.org_id ORDER BY o.name, u.email').all();
  });
  // Ends this session on the server too, so a copied token stops working. Other devices are unaffected.
  route('POST', '/api/v1/auth/sign-out', 'authenticated', (c) => {
    service.revokeToken(c.token);
    for (const m of service.memberships(c.user!.id)) service.audit(m.orgId, c.user!.email, 'auth.sign_out', c.user!.id);
    return { signedOut: true };
  });
  route('GET', '/api/v1/me', 'authenticated', (c) => ({ user: c.user, organizations: service.memberships(c.user!.id), currentOrg: c.orgId, role: c.role }));

  // ---------------------------------------------------------- products & inventory
  route('GET', '/api/v1/products', 'read', (c) => service.listProducts(org(c)));
  route('POST', '/api/v1/products', 'product:write', (c) => service.createProduct(org(c), c.body as never, actor(c)));
  route('GET', '/api/v1/products/:id', 'read', (c) => service.getProduct(org(c), c.params.id));
  route('PATCH', '/api/v1/products/:id', 'product:write', (c) => service.updateProduct(org(c), c.params.id, c.body as never, actor(c)));
  route('POST', '/api/v1/products/:id/components', 'product:write', (c) => service.addComponent(org(c), c.params.id, c.body, actor(c)));
  route('POST', '/api/v1/products/:id/links', 'product:write', (c) => service.addComponentLink(org(c), c.params.id, c.body, actor(c)));
  route('GET', '/api/v1/products/:id/questions', 'read', (c) => service.listQuestions(org(c), c.params.id));
  route('POST', '/api/v1/products/:id/questions/answer', 'product:write', (c) => {
    const b = c.body as { fact?: string; value?: unknown };
    if (!b?.fact) throw invalid('fact required');
    return service.answerQuestion(org(c), c.params.id, b.fact, b.value, actor(c));
  });
  route('GET', '/api/v1/products/:id/release-gate', 'read', (c) => service.evaluateGate(org(c), c.params.id, { ref: c.url.searchParams.get('ref') ?? undefined, commit: c.url.searchParams.get('commit') ?? undefined }));
  route('PUT', '/api/v1/products/:id/gate-policy', 'gate:manage', (c) => service.setGatePolicy(org(c), c.params.id, c.body, actor(c)));
  route('GET', '/api/v1/products/:id/gate-exceptions', 'read', (c) => service.listGateExceptions(org(c), c.params.id));
  route('POST', '/api/v1/products/:id/gate-exceptions', 'gate:manage', (c) => service.addGateException(org(c), c.params.id, c.body, actor(c)));

  // ---------------------------------------------------------- assessments
  route('GET', '/api/v1/assessments', 'read', (c) => service.listAssessments(org(c), c.url.searchParams.get('productId') ?? undefined));
  route('POST', '/api/v1/assessments', 'assessment:run', (c) => {
    const b = c.body as { productId?: string; scope?: unknown; run?: boolean; runnerId?: string };
    if (!b?.productId) throw invalid('productId required');
    const runnerId = String(b.runnerId ?? 'embedded');
    if (runnerId === 'embedded' && !config.embeddedRunner) throw new HttpError(409, 'no_embedded_runner', 'This deployment has no embedded runner; choose a registered standalone or desktop runner');
    const a = service.createAssessment(org(c), b.productId, b.scope, actor(c), { allowPrivateTargets: config.allowPrivateTargets, repoRoots: config.repoRoots }, runnerId);
    if (b.run !== false) jobs.enqueue(org(c), a.id);
    return service.getAssessment(org(c), a.id);
  });
  route('GET', '/api/v1/assessments/:id', 'read', (c) => service.getAssessment(org(c), c.params.id));
  route('POST', '/api/v1/assessments/:id/run', 'assessment:run', (c) => {
    const a = service.getAssessment(org(c), c.params.id);
    if (['queued', 'running'].includes(a.status)) throw new HttpError(409, 'conflict', `assessment is ${a.status}`);
    service.audit(org(c), c.user!.email, 'assessment.run', a.id);
    jobs.enqueue(org(c), a.id);
    return service.getAssessment(org(c), a.id);
  });
  route('POST', '/api/v1/assessments/:id/cancel', 'assessment:run', (c) => {
    service.getAssessment(org(c), c.params.id);
    const ok = jobs.cancel(org(c), c.params.id);
    service.audit(org(c), c.user!.email, 'assessment.cancel', c.params.id, { accepted: ok });
    return { cancelled: ok };
  });
  route('GET', '/api/v1/assessments/:id/observations', 'read', (c) => {
    service.getAssessment(org(c), c.params.id);
    return (db.prepare('SELECT json FROM observations WHERE org_id = ? AND assessment_id = ?').all(org(c), c.params.id) as Array<{ json: string }>).map((r) => JSON.parse(r.json));
  });
  route('GET', '/api/v1/assessments/:id/report.json', 'read', (c) => service.report(org(c), c.params.id, orgName(c)));
  route('GET', '/api/v1/assessments/:id/report.html', 'read', (c) => ({ __html: renderReportHtml(service.report(org(c), c.params.id, orgName(c))) }));

  // ---------------------------------------------------------- findings, review, evidence
  route('GET', '/api/v1/findings', 'read', (c) => service.listFindings(org(c), { assessmentId: c.url.searchParams.get('assessmentId') ?? undefined, productId: c.url.searchParams.get('productId') ?? undefined, state: c.url.searchParams.get('state') ?? undefined }));
  route('GET', '/api/v1/findings/:id', 'read', (c) => service.getFinding(org(c), c.params.id));
  route('PATCH', '/api/v1/findings/:id', 'finding:triage', (c) => service.updateFinding(org(c), c.params.id, (c.body ?? {}) as Record<string, unknown>, actor(c)));
  route('POST', '/api/v1/findings/:id/legal-review', 'finding:legal_review', (c) => service.legalReview(org(c), c.params.id, c.body, actor(c)));
  route('POST', '/api/v1/findings/:id/retest', 'assessment:run', (c) => {
    const f = service.getFinding(org(c), c.params.id);
    const prev = service.getAssessment(org(c), f.assessmentId);
    const a = service.createAssessment(org(c), prev.productId, prev.scope, actor(c), { allowPrivateTargets: config.allowPrivateTargets, repoRoots: config.repoRoots }, prev.runnerTarget);
    if (['accepted', 'remediation_in_progress'].includes(f.finding.reviewState)) service.updateFinding(org(c), c.params.id, { reviewState: 'retest_pending', note: `retest ${a.id}` }, actor(c));
    jobs.enqueue(org(c), a.id);
    return { retestAssessmentId: a.id };
  });
  route('GET', '/api/v1/review-tasks', 'read', (c) => service.listReviewTasks(org(c), { assessmentId: c.url.searchParams.get('assessmentId') ?? undefined, status: c.url.searchParams.get('status') ?? undefined }));
  route('POST', '/api/v1/review-tasks/:id/complete', 'review:complete', (c) => service.completeReviewTask(org(c), c.params.id, c.body, actor(c)));
  route('GET', '/api/v1/evidence/:id', 'read', (c) => service.getEvidence(org(c), c.params.id));
  route('DELETE', '/api/v1/evidence/:id', 'evidence:delete', (c) => (service.purgeEvidence(org(c), c.params.id, c.user!.email, String((c.body as { reason?: string })?.reason ?? 'manual deletion')), { purged: true }));
  route('GET', '/api/v1/ai-safety/scenarios', 'read', () => AI_SAFETY_SCENARIOS);

  // ---------------------------------------------------------- registry & coverage
  route('GET', '/api/v1/rules', 'read', (c) => service.listRules({ jurisdiction: c.url.searchParams.get('jurisdiction') ?? undefined, family: c.url.searchParams.get('family') ?? undefined, category: c.url.searchParams.get('category') ?? undefined }));
  route('GET', '/api/v1/rules/:id/history', 'read', (c) => service.ruleHistory(decodeURIComponent(c.params.id)));
  route('GET', '/api/v1/coverage', 'read', () => {
    const rules = service.listRules();
    const jurisdictions = [...new Set(rules.map((r) => r.rule.jurisdiction))].sort();
    const families = [...new Set(rules.map((r) => r.rule.checkFamily))].sort();
    const matrix = families.map((f) => ({
      family: f,
      title: (FAMILY_TITLES as Record<string, string>)[f] ?? f,
      cells: jurisdictions.map((jur) => {
        const rs = rules.filter((r) => r.rule.checkFamily === f && r.rule.jurisdiction === jur);
        return { jurisdiction: jur, rules: rs.length, byStatus: rs.reduce<Record<string, number>>((a, r) => ((a[r.rule.status] = (a[r.rule.status] ?? 0) + 1), a), {}), automated: rs.filter((r) => r.rule.evaluation.method !== 'manual').length };
      }),
    }));
    return { jurisdictions, matrix, checks: ALL_CHECKS.map((c) => ({ id: c.id, family: c.family, title: c.title, mode: c.mode, kind: c.kind, conclusionCeiling: c.conclusionCeiling, limitations: c.limitations })), connectors: CONNECTORS, statement: 'Coverage reflects the rule packs and checks listed here only. The Legislator does not assess all laws.' };
  });
  route('GET', '/api/v1/connectors', 'read', () => CONNECTORS);
  route('GET', '/api/v1/rule-changes', 'read', () => service.listProposals());
  route('POST', '/api/v1/rule-changes/sync', 'registry', async (c) => {
    const r = service.syncRulePacks(config.rulePacksDir, c.user!.email);
    if (r.proposalId) for (const m of service.memberships(c.user!.id)) await hooks.emit(m.orgId, 'rule_change.proposed', { proposalId: r.proposalId, changes: r.changes });
    return r;
  });
  route('POST', '/api/v1/rule-changes/:id/approve', 'registry', async (c) => {
    const r = service.decideProposal(c.params.id, 'approve', c.user!.email, String((c.body as { note?: string })?.note ?? ''));
    for (const m of service.memberships(c.user!.id)) await hooks.emit(m.orgId, 'rule_change.decided', { proposalId: c.params.id, ...r });
    return r;
  });
  route('POST', '/api/v1/rule-changes/:id/reject', 'registry', (c) => service.decideProposal(c.params.id, 'reject', c.user!.email, String((c.body as { note?: string })?.note ?? '')));

  // ---------------------------------------------------------- org administration
  route('GET', '/api/v1/audit-log', 'audit:read', (c) => ({ verification: service.verifyAudit(org(c)), entries: service.listAudit(org(c), Number(c.url.searchParams.get('limit') ?? 200)) }));
  route('GET', '/api/v1/secrets', 'secrets:manage', (c) => service.listSecrets(org(c)));
  route('POST', '/api/v1/secrets', 'secrets:manage', (c) => {
    const b = c.body as { name?: string; value?: string; scope?: string };
    return service.putSecret(org(c), String(b?.name ?? ''), String(b?.value ?? ''), String(b?.scope ?? 'general'), c.user!.email);
  });
  route('DELETE', '/api/v1/secrets/:id', 'secrets:manage', (c) => (service.deleteSecret(org(c), c.params.id, c.user!.email), { deleted: true }));
  route('GET', '/api/v1/webhooks', 'webhooks:manage', (c) => ({ webhooks: service.listWebhooks(org(c)), deliveries: service.listDeliveries(org(c)) }));
  route('POST', '/api/v1/webhooks', 'webhooks:manage', (c) => {
    const b = c.body as { url?: string; events?: string[] };
    const events = (b?.events ?? []).filter((e) => (WEBHOOK_EVENTS as readonly string[]).includes(e) || e === '*');
    if (!events.length) throw invalid(`events must include one of: ${WEBHOOK_EVENTS.join(', ')}`);
    return service.createWebhook(org(c), String(b?.url ?? ''), events, c.user!.email);
  });
  route('POST', '/api/v1/admin/retention/run', 'evidence:delete', (c) => ({ purged: service.runRetention(new Date(), org(c)) }));
  route('GET', '/api/v1/schemas', 'public', () => Object.keys(jsonSchemas()));
  route('GET', '/api/v1/schemas/:name', 'public', (c) => {
    const s = jsonSchemas()[c.params.name];
    if (!s) throw notFound('schema');
    return s;
  });

  // ---------------------------------------------------------- runners (registration by users)
  route('GET', '/api/v1/runners', 'read', (c) => {
    const list = service.listRunners(org(c));
    return config.embeddedRunner ? [{ ...service.embeddedRunnerInfo(config.runnerLabel), capabilities: { website: true, repository: config.repoRoots.length > 0, storage: true, privateTargets: config.allowPrivateTargets }, online: true, revoked: false }, ...list] : list;
  });
  route('POST', '/api/v1/runners', 'runner:manage', (c) => service.registerRunner(org(c), c.body, actor(c)));
  route('DELETE', '/api/v1/runners/:id', 'runner:manage', (c) => (service.revokeRunner(org(c), c.params.id, actor(c)), { revoked: true }));

  // ---------------------------------------------------------- runner protocol (runner tokens only)
  const RunnerHello = z.object({ platform: z.string().max(40), arch: z.string().max(40), version: z.string().max(40) });
  route('POST', '/api/v1/runner/heartbeat', 'runner', (c) => {
    const p = RunnerHello.safeParse(c.body);
    if (!p.success) throw invalid('heartbeat requires platform, arch, version');
    return service.runnerHeartbeat(org(c), c.runnerId!, p.data);
  });
  route('POST', '/api/v1/runner/claim', 'runner', (c) => ({ job: service.claimJob(org(c), c.runnerId!) }));
  route('POST', '/api/v1/runner/jobs/:id/progress', 'runner', (c) => service.runnerProgress(org(c), c.runnerId!, c.params.id, (c.body as { progress?: unknown })?.progress ?? {}));
  route(
    'POST',
    '/api/v1/runner/jobs/:id/result',
    'runner',
    async (c) => {
      const p = RunnerResult.safeParse(c.body);
      if (!p.success) throw invalid(`runner result: ${p.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
      if (p.data.jobId !== c.params.id) throw invalid('jobId mismatch');
      service.remoteJob(org(c), c.runnerId!, c.params.id);
      const reg = service.getRunner(org(c), c.runnerId!);
      // Identity comes from the registration; platform details from the runner's own report.
      service.setRunnerInfo(org(c), c.params.id, { id: reg.id, name: reg.name, kind: reg.kind, label: reg.label, platform: p.data.runner.platform, arch: p.data.runner.arch, version: p.data.runner.version });
      if (p.data.status === 'failed') {
        await jobs.fail(org(c), c.params.id, p.data.error ?? 'runner reported failure');
        return { accepted: true, status: 'failed' };
      }
      try {
        await jobs.finalize(org(c), c.params.id, p.data.inputs as never, p.data.scan as never, p.data.status === 'cancelled' ? 'cancelled' : 'completed');
      } catch (e) {
        await jobs.fail(org(c), c.params.id, `invalid runner result: ${(e as Error).message}`);
        throw invalid('runner result could not be evaluated');
      }
      return { accepted: true, status: service.getAssessment(org(c), c.params.id).status };
    },
    32 * 1024 * 1024,
  );

  // ---------------------------------------------------------- dispatcher
  const send = (res: http.ServerResponse, status: number, body: unknown) => {
    const headers: Record<string, string> = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' };
    if (body && typeof body === 'object' && '__html' in (body as object)) {
      res.writeHead(status, { ...headers, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'" }).end((body as { __html: string }).__html);
      return;
    }
    res.writeHead(status, { ...headers, 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(body));
  };

  const readBody = (req: http.IncomingMessage, limit = MAX_BODY) =>
    new Promise<unknown>((resolveBody, reject) => {
      if (req.method === 'GET' || req.method === 'HEAD') return resolveBody(undefined);
      const chunks: Buffer[] = [];
      let size = 0;
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size > limit) {
          reject(new HttpError(413, 'too_large', 'request body too large'));
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => {
        if (!chunks.length) return resolveBody(undefined);
        if (!/application\/json/.test(String(req.headers['content-type'] ?? ''))) return reject(new HttpError(415, 'unsupported_media_type', 'content-type must be application/json'));
        try {
          resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          reject(invalid('invalid JSON'));
        }
      });
      req.on('error', reject);
    });

  const serveStatic = (url: URL, res: http.ServerResponse) => {
    const map: Record<string, [string, string]> = {
      '/': [join(WEB_SRC_DIR, 'index.html'), 'text/html; charset=utf-8'],
      '/app.js': [join(WEB_DIR, 'app.js'), 'text/javascript; charset=utf-8'],
      '/app.css': [join(WEB_DIR, 'app.css'), 'text/css; charset=utf-8'],
    };
    const entry = map[url.pathname] ?? (extname(url.pathname) ? undefined : map['/']);
    if (!entry || !existsSync(entry[0])) {
      res.writeHead(entry ? 503 : 404, { 'content-type': 'text/plain' }).end(entry ? 'Dashboard not built. Run: npm run build:web' : 'not found');
      return;
    }
    res.writeHead(200, {
      'content-type': entry[1],
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    }).end(readFileSync(entry[0]));
  };

  // Host allowlist. With development sign-in this stops DNS rebinding: a web page whose name resolves
  // to 127.0.0.1 would otherwise be "same origin" with this server and could sign in as any user.
  const enforceHost = config.authMode === 'local-dev' || config.allowedHosts.length > 0;
  const hostAllowed = (header: string) => {
    const name = header.toLowerCase().replace(/:\d+$/, '');
    return LOOPBACK_HOSTS.has(name) || config.allowedHosts.includes(name);
  };

  const server = http.createServer(async (req, res) => {
    if (enforceHost && !hostAllowed(String(req.headers.host ?? ''))) return send(res, 421, { error: { code: 'misdirected', message: 'this server does not answer for that host name (see LEGISLATOR_ALLOWED_HOSTS)' } });
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/')) return serveStatic(url, res);
    // CORS for native clients (mobile WebViews) — explicit origin allowlist only; bearer tokens, no cookies.
    const origin = String(req.headers.origin ?? '');
    if (origin && config.corsOrigins.includes(origin)) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('vary', 'Origin');
      res.setHeader('access-control-allow-headers', 'authorization, content-type, x-legislator-org');
      res.setHeader('access-control-allow-methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
      res.setHeader('access-control-max-age', '600');
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(origin && config.corsOrigins.includes(origin) ? 204 : 403).end();
      return;
    }
    try {
      const r = routes.find((x) => x.method === req.method && x.pattern.test(url.pathname));
      if (!r) throw new HttpError(404, 'not_found', 'route not found');
      const m = url.pathname.match(r.pattern)!;
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      const ctx: Ctx = { req, url, params, body: undefined, user: null, orgId: null, role: null, runnerId: null, token: '' };
      const auth = String(req.headers.authorization ?? '');
      const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      ctx.token = bearer;
      if (r.perm === 'runner') {
        // Runner tokens are scoped to one runner in one organization and can only use the runner protocol.
        const rr = bearer ? service.resolveRunnerToken(bearer) : null;
        if (!rr) throw new HttpError(401, 'unauthorized', 'runner authentication required');
        ctx.orgId = rr.orgId;
        ctx.runnerId = rr.runnerId;
      }
      // Authenticate before reading large bodies.
      if (r.perm !== 'public' && r.perm !== 'runner' && !(bearer && service.resolveToken(bearer))) throw new HttpError(401, 'unauthorized', 'authentication required');
      ctx.body = await readBody(req, r.maxBody);
      if (r.perm !== 'public' && r.perm !== 'runner') {
        ctx.user = bearer ? service.resolveToken(bearer) : null;
        if (!ctx.user) throw new HttpError(401, 'unauthorized', 'authentication required');
        if (r.perm === 'registry') {
          if (ctx.user.platformRole !== 'registry_maintainer') throw new HttpError(403, 'forbidden', 'registry maintainer role required');
        } else if (r.perm !== 'authenticated' || req.headers['x-legislator-org']) {
          const orgs = service.memberships(ctx.user.id);
          const wanted = String(req.headers['x-legislator-org'] ?? orgs[0]?.orgId ?? '');
          const role = service.membership(wanted, ctx.user.id);
          // Non-members get 404 for org-scoped routes: organization existence is not disclosed.
          if (!role) throw new HttpError(r.perm === 'authenticated' ? 403 : 404, r.perm === 'authenticated' ? 'forbidden' : 'not_found', r.perm === 'authenticated' ? 'not a member of that organization' : 'not found');
          ctx.orgId = wanted;
          ctx.role = role;
          if (r.perm !== 'authenticated' && !can(role, r.perm)) throw new HttpError(403, 'forbidden', `role "${role}" lacks permission "${r.perm}"`);
        }
      }
      const out = await r.handler(ctx);
      send(res, req.method === 'POST' && /\/(products|assessments|secrets|webhooks|components|links|gate-exceptions|runners)$/.test(url.pathname) ? 201 : 200, out ?? { ok: true });
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: { code: e.code, message: redactValue(e.message).value } });
      console.error('[legislator] internal error', (e as Error).message);
      send(res, 500, { error: { code: 'internal', message: 'internal error' } });
    }
  });

  return {
    server,
    service,
    jobs,
    config,
    close: async () => {
      await jobs.idle();
      await new Promise<void>((r) => server.close(() => r()));
      db.close();
    },
  };
}

/** Seeds isolated local development identities (never used in production). */
export function seedDevelopment(service: Service): { orgs: Array<{ id: string; name: string }> } {
  if (service.userByEmail('admin@hcg.local')) return { orgs: [] };
  const hcg = service.createOrg('HCG Development');
  const other = service.createOrg('Other Tenant (isolation test)');
  const users: Array<[string, string, Role, string]> = [
    ['admin@hcg.local', 'Dev Admin', 'admin', hcg.id],
    ['auditor@hcg.local', 'Dev Auditor', 'auditor', hcg.id],
    ['legal@hcg.local', 'Dev Legal Reviewer', 'legal_reviewer', hcg.id],
    ['viewer@hcg.local', 'Dev Viewer', 'viewer', hcg.id],
    ['owner@other.local', 'Other Tenant Owner', 'owner', other.id],
  ];
  for (const [email, name, role, orgId] of users) {
    const u = service.createUser(email, name, email === 'admin@hcg.local' ? 'registry_maintainer' : 'none');
    service.addMember(orgId, u.id, role);
  }
  service.audit(hcg.id, 'system', 'dev.seed', hcg.id, { users: users.length });
  return { orgs: [hcg, other] };
}
