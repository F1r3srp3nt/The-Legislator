/**
 * The Legislator ★ dashboard — a dependency-free SPA over the documented JSON API.
 * All data is rendered via textContent (never innerHTML) because findings and
 * evidence contain content from untrusted scanned targets.
 */

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const state = {
  token: sessionStorage.getItem('lgt') ?? '',
  org: sessionStorage.getItem('org') ?? '',
  me: null as Json,
  meta: null as Json,
};

// ------------------------------------------------------------------ DOM helpers
type Child = Node | string | number | null | undefined | false | Child[];
function h(tag: string, attrs: Record<string, unknown> = {}, ...children: Child[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    // CSSOM assignment is permitted under the strict CSP (style attributes are not).
    else if (k === 'style') el.style.cssText = String(v);
    else if (k === 'href') el.setAttribute('href', /^(#|\/|https?:)/.test(String(v)) ? String(v) : '#');
    else el.setAttribute(k, String(v));
  }
  const add = (c: Child) => {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) c.forEach(add);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  };
  children.forEach(add);
  return el;
}
const STAR = () => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', '22');
  s.setAttribute('height', '22');
  s.setAttribute('aria-hidden', 'true');
  const p1 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p1.setAttribute('d', 'M12 1.8l2.6 6.9 7.4.4-5.8 4.6 2 7.1L12 16.8 5.8 20.8l2-7.1L2 9.1l7.4-.4z');
  p1.setAttribute('fill', 'none');
  p1.setAttribute('stroke', 'currentColor');
  p1.setAttribute('stroke-width', '1.4');
  const p2 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p2.setAttribute('d', 'M12 5.6l1.6 4.2 4.5.2-3.5 2.8 1.2 4.3L12 14.7l-3.8 2.4 1.2-4.3L5.9 10l4.5-.2z');
  p2.setAttribute('fill', 'currentColor');
  s.append(p1, p2);
  return s;
};

const RESULT: Record<string, string> = { passed: 'Passed', failed: 'Failed', inconclusive: 'Inconclusive', not_tested: 'Not tested', not_applicable: 'Not applicable' };
const CATEGORY: Record<string, string> = { suspected_violation: 'Suspected violation', potential_risk: 'Potential risk', recommendation: 'Recommendation', manual_legal_assessment_required: 'Manual legal assessment required', confirmed_violation: 'Confirmed violation' };
const pill = (cls: string, text: string) => h('span', { class: `pill ${cls}` }, text);
const resultPill = (r: string) => pill(`r-${r}`, RESULT[r] ?? r);
const catPill = (c: string) => pill(`c-${c}`, CATEGORY[c] ?? c);
const fmt = (s: string | null | undefined) => (s ? new Date(s).toLocaleString() : '—');

// ------------------------------------------------------------------ API
class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
async function api(method: string, path: string, body?: unknown): Promise<Json> {
  const headers: Record<string, string> = {};
  if (state.token) headers.authorization = `Bearer ${state.token}`;
  if (state.org) headers['x-legislator-org'] = state.org;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(`/api/v1${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const isJson = (r.headers.get('content-type') ?? '').includes('json');
  const data = isJson ? await r.json() : await r.text();
  if (r.status === 401) {
    logout();
    throw new ApiError(401, 'Session expired');
  }
  if (!r.ok) throw new ApiError(r.status, data?.error?.message ?? `HTTP ${r.status}`);
  return data;
}
async function download(path: string, filename: string) {
  const r = await fetch(`/api/v1${path}`, { headers: { authorization: `Bearer ${state.token}`, 'x-legislator-org': state.org } });
  const blob = await r.blob();
  const a = h('a', { download: filename }) as HTMLAnchorElement;
  a.href = URL.createObjectURL(blob);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function logout() {
  sessionStorage.clear();
  state.token = '';
  state.org = '';
  state.me = null;
  location.hash = '#/login';
}

// ------------------------------------------------------------------ layout
const NAV: Array<[string, string]> = [
  ['#/products', 'Products & inventory'],
  ['#/assessments', 'Assessments & scan progress'],
  ['#/findings', 'Findings & evidence'],
  ['#/review', 'Human review queue'],
  ['#/remediation', 'Remediation & retesting'],
  ['#/coverage', 'Standards & jurisdictions'],
  ['#/changes', 'Regulatory changes'],
  ['#/audit', 'Audit history & exports'],
];
function layout(content: HTMLElement): HTMLElement {
  const hash = location.hash || '#/products';
  return h(
    'div',
    { class: 'shell' },
    h(
      'aside',
      {},
      h('div', { class: 'brand' }, STAR(), h('span', {}, 'The Legislator ★')),
      h('div', { class: 'endorse' }, 'a Hakmi Capital Group production'),
      h('nav', { 'aria-label': 'Main' }, NAV.map(([href, label]) => h('a', { href, class: hash.startsWith(href) ? 'active' : '', 'aria-current': hash.startsWith(href) ? 'page' : undefined }, label))),
      state.me &&
        h(
          'div',
          { class: 'who' },
          h('div', {}, state.me.user.email),
          state.me.organizations.length > 1
            ? h('select', { 'aria-label': 'Organization', onchange: (e: Event) => { state.org = (e.target as HTMLSelectElement).value; sessionStorage.setItem('org', state.org); render(); } }, state.me.organizations.map((o: Json) => h('option', { value: o.orgId, selected: o.orgId === state.org ? 'selected' : undefined }, `${o.orgName} (${o.role})`)))
            : h('div', {}, `${state.me.organizations[0]?.orgName ?? ''} · ${state.me.role}`),
          h('div', { class: 'row', style: 'margin-top:8px' }, h('button', { onclick: logout }, 'Sign out')),
          state.meta?.authMode === 'local-dev' && h('p', { class: 'small' }, 'Local development authentication'),
        ),
    ),
    h('main', { id: 'main' }, content),
  );
}

function coverageBar(c: Json) {
  const total = c.passed + c.failed + c.inconclusive + c.not_tested + c.not_applicable || 1;
  return h('div', { class: 'bar', role: 'img', 'aria-label': `passed ${c.passed}, failed ${c.failed}, inconclusive ${c.inconclusive}, not tested ${c.not_tested}, not applicable ${c.not_applicable}` }, ['passed', 'failed', 'inconclusive', 'not_tested', 'not_applicable'].map((k) => h('span', { class: k, style: `width:${(100 * c[k]) / total}%` })));
}
function coverageTable(coverage: Json) {
  if (!coverage) return h('p', { class: 'muted' }, 'Not evaluated yet.');
  const totals = coverage.totals;
  return h(
    'div',
    {},
    h('div', { class: 'grid4' }, ['passed', 'failed', 'inconclusive', 'not_tested', 'not_applicable'].map((k) => h('div', { class: `stat r-${k}` }, h('b', {}, totals[k]), RESULT[k]))),
    h('p', { class: 'notice' }, coverage.statement),
    h(
      'table',
      {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Check family'), h('th', {}, 'Results'), ...['passed', 'failed', 'inconclusive', 'not_tested', 'not_applicable'].map((k) => h('th', {}, RESULT[k])), h('th', {}, 'Rules: applicable / unknown / n.a.'))),
      h('tbody', {}, Object.entries(coverage.byFamily).filter(([k]) => k.startsWith('F')).map(([k, c]: [string, Json]) => h('tr', {}, h('td', {}, familyTitle(k)), h('td', {}, coverageBar(c)), ...['passed', 'failed', 'inconclusive', 'not_tested', 'not_applicable'].map((x) => h('td', { class: `r-${x}` }, c[x])), h('td', {}, `${c.rulesApplicable} / ${c.rulesUnknown} / ${c.rulesNotApplicable}`)))),
    ),
  );
}
const familyTitle = (id: string) => state.meta?.families.find((f: Json) => f.id === id)?.title ?? id;

function errorBox(e: unknown) {
  return h('div', { class: 'error', role: 'alert' }, (e as Error).message);
}
function formJson(form: HTMLFormElement): Record<string, string> {
  return Object.fromEntries(new FormData(form).entries()) as Record<string, string>;
}

// ------------------------------------------------------------------ screens
async function loginScreen() {
  const users = await api('GET', '/dev/users').catch(() => []);
  const msg = h('div');
  const pick = async (email: string) => {
    try {
      const r = await api('POST', '/dev/login', { email });
      state.token = r.token;
      sessionStorage.setItem('lgt', r.token);
      state.me = await api('GET', '/me');
      state.org = state.me.organizations[0]?.orgId ?? '';
      sessionStorage.setItem('org', state.org);
      location.hash = '#/products';
    } catch (e) {
      msg.replaceChildren(errorBox(e));
    }
  };
  return h(
    'div',
    { class: 'login card' },
    h('div', { class: 'brand' }, STAR(), h('span', {}, 'The Legislator ★')),
    h('div', { class: 'endorse' }, 'a Hakmi Capital Group production'),
    h('p', { class: 'notice' }, 'Local development sign-in. HCG Identity integration is planned and not yet connected; no production identities are used.'),
    msg,
    h('table', {}, h('tbody', {}, users.map((u: Json) => h('tr', {}, h('td', {}, u.email), h('td', {}, u.role), h('td', { class: 'muted' }, u.org), h('td', {}, h('button', { onclick: () => pick(u.email) }, 'Sign in')))))),
  );
}

async function productsScreen() {
  const products = await api('GET', '/products');
  const out = h('div');
  const create = h(
    'form',
    {
      class: 'card',
      onsubmit: async (e: Event) => {
        e.preventDefault();
        const f = formJson(e.target as HTMLFormElement);
        try {
          const profile = f.profile.trim() ? JSON.parse(f.profile) : {};
          const p = await api('POST', '/products', { name: f.name, description: f.description, profile });
          location.hash = `#/products/${p.id}`;
        } catch (err) {
          out.replaceChildren(errorBox(err));
        }
      },
    },
    h('h2', {}, 'Add product'),
    h('label', { for: 'pn' }, 'Name'),
    h('input', { id: 'pn', name: 'name', required: 'required' }),
    h('label', { for: 'pd' }, 'Description'),
    h('input', { id: 'pd', name: 'description' }),
    h('label', { for: 'pp' }, 'Product profile (legislator.profile/v1 JSON; unknown facts may be left out and will be asked as questions)'),
    h('textarea', { id: 'pp', name: 'profile', placeholder: '{"markets":{"served":["NO"],"completeness":"complete"}}' }),
    h('div', { class: 'row', style: 'margin-top:8px' }, h('button', { class: 'primary', type: 'submit' }, 'Create product')),
    out,
  );
  return h(
    'div',
    {},
    h('h1', {}, 'Products & system inventory'),
    h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Product'), h('th', {}, 'Markets'), h('th', {}, 'Types'), h('th', {}, 'Components'), h('th', {}, 'Updated'))), h('tbody', {}, products.map((p: Json) => h('tr', {}, h('td', {}, h('a', { href: `#/products/${p.id}` }, p.name)), h('td', {}, `${p.profile.markets.served.join(', ') || 'unknown'} (${p.profile.markets.completeness})`), h('td', {}, p.profile.productTypes.join(', ') || 'unknown'), h('td', {}, p.components.length), h('td', {}, fmt(p.updatedAt)))))),
    products.length === 0 && h('p', { class: 'muted' }, 'No products yet.'),
    create,
  );
}

async function productScreen(id: string) {
  const [p, questions, assessments, exceptions] = await Promise.all([api('GET', `/products/${id}`), api('GET', `/products/${id}/questions`), api('GET', `/assessments?productId=${id}`), api('GET', `/products/${id}/gate-exceptions`)]);
  const msg = h('div');
  const qList = h(
    'div',
    {},
    questions.length
      ? questions.map((q: Json) =>
          h(
            'form',
            {
              class: 'card',
              onsubmit: async (e: Event) => {
                e.preventDefault();
                const raw = formJson(e.target as HTMLFormElement).value;
                let value: unknown = raw;
                if (q.answerType === 'list' || q.answerType === 'markets') value = raw.split(',').map((s) => s.trim()).filter(Boolean);
                try {
                  await api('POST', `/products/${id}/questions/answer`, { fact: q.fact, value });
                  render();
                } catch (err) {
                  msg.replaceChildren(errorBox(err));
                }
              },
            },
            h('div', {}, pill(q.status === 'open' ? 'r-inconclusive' : 'r-passed', q.status), h('strong', {}, q.question)),
            h('div', { class: 'small muted' }, `${q.fact} · raised by ${q.raisedBy.length} rule(s)`),
            h(
              'div',
              { class: 'row', style: 'margin-top:6px' },
              q.answerType === 'tri'
                ? h('select', { name: 'value', 'aria-label': 'Answer' }, ['yes', 'no', 'unknown'].map((v) => h('option', { value: v }, v)))
                : h('input', { name: 'value', 'aria-label': 'Answer', placeholder: q.answerType === 'markets' ? 'e.g. NO, EU, US-CA' : 'comma-separated' }),
              h('button', { type: 'submit' }, 'Answer'),
            ),
          ),
        )
      : h('p', { class: 'muted' }, 'No open applicability questions. Run an assessment to generate them.'),
  );
  const comp = h(
    'form',
    {
      class: 'card',
      onsubmit: async (e: Event) => {
        e.preventDefault();
        try {
          await api('POST', `/products/${id}/components`, formJson(e.target as HTMLFormElement));
          render();
        } catch (err) {
          msg.replaceChildren(errorBox(err));
        }
      },
    },
    h('h3', {}, 'Add component'),
    h('div', { class: 'row' }, h('select', { name: 'kind', 'aria-label': 'Kind' }, ['website', 'native_app', 'api', 'identity_provider', 'database', 'storage', 'payment_service', 'external_vendor', 'ai_model', 'other'].map((k) => h('option', { value: k }, k))), h('input', { name: 'name', placeholder: 'Name', required: 'required', 'aria-label': 'Component name' }), h('select', { name: 'environment', 'aria-label': 'Environment' }, ['production', 'staging', 'test', 'development', 'unknown'].map((k) => h('option', { value: k }, k))), h('input', { name: 'location', placeholder: 'URL / region / identifier', 'aria-label': 'Location' }), h('button', { type: 'submit' }, 'Add')),
  );
  const link = p.components.length >= 2 && h(
    'form',
    {
      class: 'card',
      onsubmit: async (e: Event) => {
        e.preventDefault();
        const f = formJson(e.target as HTMLFormElement);
        try {
          await api('POST', `/products/${id}/links`, { ...f, dataCategories: f.dataCategories ? f.dataCategories.split(',').map((s) => s.trim()) : [] });
          render();
        } catch (err) {
          msg.replaceChildren(errorBox(err));
        }
      },
    },
    h('h3', {}, 'Add relationship'),
    h('div', { class: 'row' }, h('select', { name: 'from', 'aria-label': 'From' }, p.components.map((c: Json) => h('option', { value: c.id }, c.name))), h('select', { name: 'relation', 'aria-label': 'Relation' }, ['calls', 'stores_in', 'authenticates_with', 'pays_through', 'sends_data_to', 'embeds', 'other'].map((k) => h('option', { value: k }, k))), h('select', { name: 'to', 'aria-label': 'To' }, p.components.map((c: Json) => h('option', { value: c.id }, c.name))), h('input', { name: 'dataCategories', placeholder: 'data categories', 'aria-label': 'Data categories' }), h('button', { type: 'submit' }, 'Link')),
  );
  const nameOf = (cid: string) => p.components.find((c: Json) => c.id === cid)?.name ?? cid;
  return h(
    'div',
    {},
    h('h1', {}, p.name),
    h('p', { class: 'muted' }, p.description),
    msg,
    h('div', { class: 'row' }, h('a', { class: 'btn', href: `#/assess/${id}` }, 'New assessment'), h('a', { class: 'btn', href: `#/gate/${id}` }, 'Release gate')),
    h('h2', {}, `Applicability questions (${questions.filter((q: Json) => q.status !== 'answered').length} open)`),
    h('p', { class: 'small muted' }, 'Unknown facts keep rules in "unknown applicability" — they are never silently treated as not applicable.'),
    qList,
    h('h2', {}, 'System inventory'),
    h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Kind'), h('th', {}, 'Name'), h('th', {}, 'Environment'), h('th', {}, 'Location'))), h('tbody', {}, p.components.map((c: Json) => h('tr', {}, h('td', {}, c.kind), h('td', {}, c.name), h('td', {}, c.environment), h('td', {}, c.location))))),
    p.links.length > 0 && h('ul', {}, p.links.map((l: Json) => h('li', {}, `${nameOf(l.from)} — ${l.relation} → ${nameOf(l.to)}${l.dataCategories.length ? ` (${l.dataCategories.join(', ')})` : ''}`))),
    comp,
    link,
    h('h2', {}, 'Assessments'),
    assessmentsTable(assessments),
    h('h2', {}, 'Gate exceptions'),
    exceptions.length ? h('ul', {}, exceptions.map((x: Json) => h('li', {}, `${JSON.stringify(x.scope)} — owner ${x.owner}, expires ${fmt(x.expiresAt)}${x.expired ? ' (expired)' : ''}: ${x.reason}`))) : h('p', { class: 'muted' }, 'None.'),
    h('h2', {}, 'Profile (legislator.profile/v1)'),
    h('pre', {}, JSON.stringify(p.profile, null, 2)),
  );
}

function assessmentsTable(list: Json[]) {
  if (!list.length) return h('p', { class: 'muted' }, 'No assessments yet.');
  return h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Assessment'), h('th', {}, 'Status'), h('th', {}, 'Environment / build'), h('th', {}, 'Coverage'), h('th', {}, 'Created'))), h('tbody', {}, list.map((a) => h('tr', {}, h('td', {}, h('a', { href: `#/assessments/${a.id}` }, a.id), a.reassessmentEligible && h('div', {}, pill('r-inconclusive', 'eligible for reassessment'))), h('td', {}, a.status), h('td', {}, `${a.environment} · ${a.build.ref || '—'} ${a.build.commit ? a.build.commit.slice(0, 10) : ''}`), h('td', {}, a.coverage ? coverageBar(a.coverage.totals) : '—'), h('td', {}, fmt(a.createdAt))))));
}

async function assessSetupScreen(productId: string) {
  const p = await api('GET', `/products/${productId}`);
  const msg = h('div');
  const caps = state.meta.capabilities;
  return h(
    'form',
    {
      onsubmit: async (e: Event) => {
        e.preventDefault();
        const f = formJson(e.target as HTMLFormElement);
        try {
          const scope: Json = { environment: f.environment, build: { ref: f.buildRef, commit: f.commit, artifact: '' }, budget: { maxPages: Number(f.maxPages), maxDurationMs: Number(f.maxSeconds) * 1000 }, allowPrivateNetwork: f.allowPrivate === 'on' };
          const urls = f.urls.split(/\s+/).filter(Boolean);
          if (urls.length) scope.website = { startUrls: urls, allowedHosts: f.hosts.split(/[\s,]+/).filter(Boolean), respectRobots: f.robots === 'on', exposureProbes: f.probes === 'on' };
          if (f.repo.trim()) scope.repository = { path: f.repo.trim() };
          scope.storage = f.storage.trim() ? JSON.parse(f.storage) : [];
          const a = await api('POST', '/assessments', { productId, scope });
          location.hash = `#/assessments/${a.id}`;
        } catch (err) {
          msg.replaceChildren(errorBox(err));
        }
      },
    },
    h('h1', {}, `Assessment setup — ${p.name}`),
    h('p', { class: 'notice' }, 'Only scan targets you are authorized to test. The crawler stays within the hosts listed below, refuses private network addresses unless this deployment permits them, never executes page scripts, and treats all scanned content as untrusted data.'),
    msg,
    h('div', { class: 'grid2' },
      h('div', { class: 'card' },
        h('h2', {}, 'Scope'),
        h('label', { for: 'urls' }, 'Website start URLs (space separated)'), h('textarea', { id: 'urls', name: 'urls', style: 'min-height:60px' }),
        h('label', { for: 'hosts' }, 'Allowed hosts (defaults to start URL hosts)'), h('input', { id: 'hosts', name: 'hosts' }),
        h('label', {}, h('input', { type: 'checkbox', name: 'robots', checked: 'checked', style: 'width:auto' }), ' Respect robots.txt'),
        h('label', {}, h('input', { type: 'checkbox', name: 'probes', checked: 'checked', style: 'width:auto' }), ' Probe well-known sensitive paths (/.env, /.git/HEAD, …; bodies never stored)'),
        h('label', { for: 'repo' }, `Repository path ${caps.repositoryInspection ? '(must be under the configured roots)' : '(disabled: LEGISLATOR_REPO_ROOTS not configured)'}`), h('input', { id: 'repo', name: 'repo', disabled: caps.repositoryInspection ? undefined : 'disabled' }),
        h('label', { for: 'storage' }, 'Storage targets (JSON array of {name, endpoint, intendedVisibility, expectedPublicContent, protectedKeys})'), h('textarea', { id: 'storage', name: 'storage', placeholder: '[{"name":"assets","endpoint":"https://bucket.s3.eu-north-1.amazonaws.com/","intendedVisibility":"public","expectedPublicContent":["image/*"]}]' }),
        caps.privateTargets && h('label', {}, h('input', { type: 'checkbox', name: 'allowPrivate', style: 'width:auto' }), ' Allow private-network targets (development fixtures only)'),
      ),
      h('div', { class: 'card' },
        h('h2', {}, 'Environment, build and budget'),
        h('label', { for: 'env' }, 'Environment'), h('select', { id: 'env', name: 'environment' }, ['test', 'staging', 'production', 'development'].map((x) => h('option', { value: x }, x))),
        h('label', { for: 'bref' }, 'Build reference (release/tag)'), h('input', { id: 'bref', name: 'buildRef' }),
        h('label', { for: 'commit' }, 'Commit SHA (auto-filled from repository if empty)'), h('input', { id: 'commit', name: 'commit' }),
        h('label', { for: 'mp' }, 'Max pages'), h('input', { id: 'mp', name: 'maxPages', type: 'number', value: '25', min: '1', max: '500' }),
        h('label', { for: 'ms' }, 'Max duration (seconds)'), h('input', { id: 'ms', name: 'maxSeconds', type: 'number', value: '120', min: '1', max: '1800' }),
        h('p', { class: 'small muted' }, 'The assessment pins the currently active rule versions. Later rule changes never rewrite this assessment; they make it eligible for reassessment.'),
        h('button', { class: 'primary', type: 'submit' }, 'Create and run assessment'),
      ),
    ),
  );
}

let pollTimer: number | undefined;
async function assessmentScreen(id: string) {
  const a = await api('GET', `/assessments/${id}`);
  const active = ['queued', 'running'].includes(a.status);
  if (active) pollTimer = window.setTimeout(() => location.hash.endsWith(id) && render(), 1000);
  const [findings, observations] = active ? [[], []] : await Promise.all([api('GET', `/findings?assessmentId=${id}`), api('GET', `/assessments/${id}/observations`)]);
  return h(
    'div',
    {},
    h('h1', {}, `Assessment ${a.id}`),
    h('div', { class: 'row' },
      pill(a.status === 'completed' ? 'r-passed' : a.status === 'failed' ? 'r-failed' : 'r-inconclusive', a.status),
      h('span', { class: 'muted' }, `${a.environment} · build ${a.build.ref || '—'} ${a.build.commit || ''} · ${a.rulePins} pinned rule versions`),
      active && h('button', { class: 'danger', onclick: async () => { await api('POST', `/assessments/${id}/cancel`); render(); } }, 'Cancel scan'),
      !active && h('button', { onclick: async () => { await api('POST', `/assessments/${id}/run`); render(); } }, 'Re-run'),
      !active && h('button', { onclick: () => download(`/assessments/${id}/report.json`, `${id}.report.json`) }, 'Export JSON'),
      !active && h('button', { onclick: () => download(`/assessments/${id}/report.html`, `${id}.report.html`) }, 'Export HTML'),
    ),
    a.reassessmentEligible && h('p', { class: 'notice' }, `Eligible for reassessment: ${a.reassessmentReason}`),
    a.error && errorBox(new Error(a.error)),
    active && h('div', { class: 'card' }, h('h2', {}, 'Scan progress'), h('pre', {}, JSON.stringify(a.progress, null, 2))),
    a.scan && h('div', { class: 'card' }, h('h2', {}, 'Scan summary'), h('pre', {}, JSON.stringify(a.scan, null, 2))),
    h('h2', {}, 'Coverage'),
    coverageTable(a.coverage),
    !active && h('h2', {}, `Findings (${findings.length})`),
    !active && findingsTable(findings),
    !active && h('h2', {}, 'Technical observations'),
    !active && h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Result'), h('th', {}, 'Check'), h('th', {}, 'Mode / method'), h('th', {}, 'Summary'))), h('tbody', {}, observations.map((o: Json) => h('tr', {}, h('td', {}, resultPill(o.result)), h('td', {}, h('code', {}, o.checkId), h('div', { class: 'small muted' }, familyTitle(o.family))), h('td', {}, `${o.mode} / ${o.method}`), h('td', {}, o.summary))))),
  );
}

function findingsTable(list: Json[]) {
  if (!list.length) return h('p', { class: 'muted' }, 'No findings. That is not a compliance certification — check coverage, untested and inconclusive items.');
  return h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Assessment category'), h('th', {}, 'Finding'), h('th', {}, 'Severity / confidence'), h('th', {}, 'Requirements'), h('th', {}, 'State / owner'))), h('tbody', {}, list.map((f) => h('tr', {}, h('td', {}, catPill(f.category)), h('td', {}, h('a', { href: `#/findings/${f.id}` }, f.title), h('div', { class: 'small muted' }, familyTitle(f.family))), h('td', {}, `${f.severity} / ${f.confidence}`), h('td', { class: 'small' }, f.requirements.map((q: Json) => h('div', {}, `${q.ruleId} v${q.ruleVersion} (${q.applicability})`))), h('td', {}, f.reviewState, h('div', { class: 'small muted' }, f.owner || 'unassigned'))))));
}

async function findingsScreen() {
  const list = await api('GET', '/findings');
  return h('div', {}, h('h1', {}, 'Findings & evidence'), h('p', { class: 'notice' }, 'Technical results and legal assessments are separate. A failed check is never automatically a confirmed violation; confirmation requires a recorded legal review by an authorized reviewer.'), findingsTable(list));
}

async function findingScreen(id: string) {
  const d = await api('GET', `/findings/${id}`);
  const f = d.finding;
  const msg = h('div');
  const canLegal = state.meta.permissions[state.me.role]?.includes('finding:legal_review');
  const canTriage = state.meta.permissions[state.me.role]?.includes('finding:triage');
  const triage = canTriage && h(
    'form',
    {
      class: 'card',
      onsubmit: async (e: Event) => {
        e.preventDefault();
        const v = formJson(e.target as HTMLFormElement);
        const patch: Json = {};
        if (v.owner !== f.owner) patch.owner = v.owner;
        if (v.reviewState && v.reviewState !== f.reviewState) patch.reviewState = v.reviewState;
        if (v.note) patch.note = v.note;
        try {
          await api('PATCH', `/findings/${id}`, patch);
          render();
        } catch (err) {
          msg.replaceChildren(errorBox(err));
        }
      },
    },
    h('h2', {}, 'Triage'),
    h('label', { for: 'own' }, 'Owner'), h('input', { id: 'own', name: 'owner', value: f.owner }),
    h('label', { for: 'rs' }, 'Review state'), h('select', { id: 'rs', name: 'reviewState' }, ['open', 'in_review', 'accepted', 'dismissed', 'remediation_in_progress', 'retest_pending'].map((s) => h('option', { value: s, selected: s === f.reviewState ? 'selected' : undefined }, s))),
    h('label', { for: 'note' }, 'Note'), h('input', { id: 'note', name: 'note' }),
    h('div', { class: 'row', style: 'margin-top:8px' }, h('button', { type: 'submit' }, 'Save'), h('button', { type: 'button', onclick: async () => { try { const r = await api('POST', `/findings/${id}/retest`); location.hash = `#/assessments/${r.retestAssessmentId}`; } catch (err) { msg.replaceChildren(errorBox(err)); } } }, 'Retest now')),
  );
  const legal = canLegal && h(
    'form',
    {
      class: 'card',
      onsubmit: async (e: Event) => {
        e.preventDefault();
        try {
          await api('POST', `/findings/${id}/legal-review`, formJson(e.target as HTMLFormElement));
          render();
        } catch (err) {
          msg.replaceChildren(errorBox(err));
        }
      },
    },
    h('h2', {}, 'Record legal review'),
    h('label', { for: 'det' }, 'Determination'), h('select', { id: 'det', name: 'determination' }, ['needs_more_information', 'not_a_violation', 'confirmed_violation'].map((s) => h('option', { value: s }, s))),
    h('label', { for: 'basis' }, 'Legal basis and reasoning (min. 20 characters)'), h('textarea', { id: 'basis', name: 'basis', required: 'required' }),
    h('label', { for: 'ref' }, 'Reference (memo ID, authoritative decision)'), h('input', { id: 'ref', name: 'reference', required: 'required' }),
    h('button', { class: 'primary', type: 'submit' }, 'Record review'),
  );
  return h(
    'div',
    {},
    h('h1', {}, f.title),
    h('div', { class: 'row' }, catPill(f.category), pill('', `${f.severity} severity`), pill('', `${f.confidence} confidence`), pill('', f.reviewState)),
    msg,
    h('div', { class: 'grid2' },
      h('div', { class: 'card' }, h('h2', {}, 'Observed'), h('p', {}, f.observedBehaviour), h('h2', {}, 'Expected'), h('p', {}, f.expectedRequirement), h('h2', {}, 'Why this category'), h('ul', {}, f.categoryRationale.map((x: string) => h('li', {}, x)))),
      h('div', { class: 'card' }, h('h2', {}, 'Context'), h('p', {}, `Product ${f.product} · environment ${f.environment} · component ${f.component}`), h('p', {}, `Build ${f.build.ref || '—'} ${f.build.commit || ''} · collected ${fmt(f.collectedAt)}`), h('h2', {}, 'Limitations'), h('ul', {}, f.limitations.map((x: string) => h('li', {}, x)))),
    ),
    h('h2', {}, 'Requirements and applicability'),
    h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Rule'), h('th', {}, 'Jurisdiction'), h('th', {}, 'Category / status'), h('th', {}, 'Provision'), h('th', {}, 'Applicability'))), h('tbody', {}, f.requirements.map((q: Json) => h('tr', {}, h('td', {}, h('code', {}, `${q.ruleId} v${q.ruleVersion}`), h('div', { class: 'small' }, q.title)), h('td', {}, q.jurisdiction), h('td', {}, `${q.sourceCategory} / ${q.ruleStatus}`), h('td', {}, h('a', { href: q.sourceUrl, target: '_blank', rel: 'noopener noreferrer' }, q.provision)), h('td', {}, q.applicability, h('ul', { class: 'small' }, q.applicabilityRationale.slice(0, 5).map((x: string) => h('li', {}, x)))))))),
    h('h2', {}, 'Remediation and verification'),
    h('ul', {}, f.remediation.map((x: string) => h('li', {}, x))),
    h('ul', { class: 'muted' }, f.verificationSteps.map((x: string) => h('li', {}, x))),
    h('h2', {}, 'Evidence'),
    d.evidence.map((e: Json) => h('div', { class: 'card' }, h('div', {}, h('code', {}, e.id), ' ', pill('', e.kind ?? 'missing'), e.purged && pill('r-not_tested', 'purged'), h('span', { class: 'small muted' }, ` ${fmt(e.collectedAt)} · ${e.source ?? ''} · redactions ${e.redactions ?? 0}`)), h('p', {}, e.summary ?? ''), h('pre', {}, JSON.stringify(e.data ?? {}, null, 2)))),
    triage,
    legal,
    h('h2', {}, 'Audit history'),
    h('table', {}, h('tbody', {}, d.events.map((e: Json) => h('tr', {}, h('td', {}, fmt(e.at)), h('td', {}, e.actor), h('td', {}, e.action), h('td', { class: 'small' }, JSON.stringify(e.data)))))),
    d.legalReviews.length > 0 && h('div', {}, h('h2', {}, 'Legal reviews'), h('pre', {}, JSON.stringify(d.legalReviews, null, 2))),
  );
}

async function reviewScreen() {
  const tasks = await api('GET', '/review-tasks?status=open');
  const msg = h('div');
  return h(
    'div',
    {},
    h('h1', {}, `Human review queue (${tasks.length})`),
    h('p', { class: 'notice' }, 'Manual and behavioural checks stay "Not tested" until an authorized person records a result with evidence references. Use synthetic accounts and designated test environments only. Do not paste personal data, tokens or credentials.'),
    msg,
    tasks.map((t: Json) =>
      h(
        'form',
        {
          class: 'card',
          onsubmit: async (e: Event) => {
            e.preventDefault();
            const v = formJson(e.target as HTMLFormElement);
            const answers: Record<string, string> = {};
            for (const c of t.task.checklist) if (v[`a_${c.id}`]) answers[c.id] = v[`a_${c.id}`];
            try {
              await api('POST', `/review-tasks/${t.id}/complete`, { result: v.result, summary: v.summary, answers, evidenceNote: v.evidenceNote });
              render();
            } catch (err) {
              msg.replaceChildren(errorBox(err));
            }
          },
        },
        h('h2', {}, t.task.title),
        h('div', { class: 'small muted' }, `${familyTitle(t.task.family)} · ${t.task.mode} · assessment `, h('a', { href: `#/assessments/${t.assessmentId}` }, t.assessmentId)),
        h('p', {}, t.task.reason),
        t.task.checklist.map((c: Json) => h('div', {}, h('label', { for: `${t.id}_${c.id}` }, c.prompt, c.evidenceHint ? ` — ${c.evidenceHint}` : ''), h('input', { id: `${t.id}_${c.id}`, name: `a_${c.id}` }))),
        h('label', { for: `${t.id}_r` }, 'Result'), h('select', { id: `${t.id}_r`, name: 'result' }, ['inconclusive', 'passed', 'failed', 'not_applicable'].map((x) => h('option', { value: x }, RESULT[x]))),
        h('label', { for: `${t.id}_s` }, 'Summary'), h('input', { id: `${t.id}_s`, name: 'summary', required: 'required' }),
        h('label', { for: `${t.id}_e` }, 'Evidence references (file IDs, redacted screenshot locations)'), h('input', { id: `${t.id}_e`, name: 'evidenceNote' }),
        h('div', { class: 'row', style: 'margin-top:8px' }, h('button', { class: 'primary', type: 'submit' }, 'Record result')),
      ),
    ),
    tasks.length === 0 && h('p', { class: 'muted' }, 'Queue empty.'),
  );
}

async function remediationScreen() {
  const all = await api('GET', '/findings');
  const groups = ['regressed', 'remediation_in_progress', 'retest_pending', 'accepted', 'verified_fixed'];
  return h('div', {}, h('h1', {}, 'Remediation & retesting'), h('p', { class: 'muted' }, 'Retests create a new assessment with the same scope. Findings whose check now passes are marked verified fixed; reappearing issues are flagged as regressed.'), groups.map((g) => h('div', {}, h('h2', {}, `${g.replace(/_/g, ' ')} (${all.filter((f: Json) => f.reviewState === g).length})`), findingsTable(all.filter((f: Json) => f.reviewState === g)))));
}

async function coverageScreen() {
  const c = await api('GET', '/coverage');
  const rules = await api('GET', '/rules');
  return h(
    'div',
    {},
    h('h1', {}, 'Standards & jurisdiction coverage'),
    h('p', { class: 'notice' }, c.statement),
    h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Family'), ...c.jurisdictions.map((j: string) => h('th', {}, j)))), h('tbody', {}, c.matrix.map((row: Json) => h('tr', {}, h('td', {}, row.title), ...row.cells.map((cell: Json) => h('td', { class: 'small' }, cell.rules ? `${cell.rules} rule(s)` : '—', cell.rules ? h('div', { class: 'muted' }, Object.entries(cell.byStatus).map(([k, v]) => `${k}:${v}`).join(' ')) : null)))))),
    h('h2', {}, 'Rules'),
    h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Rule'), h('th', {}, 'Category'), h('th', {}, 'Status'), h('th', {}, 'Source'), h('th', {}, 'Dates'))), h('tbody', {}, rules.map((r: Json) => h('tr', {}, h('td', {}, h('code', {}, `${r.rule.id} v${r.rule.version}`), h('div', { class: 'small' }, r.rule.title)), h('td', {}, r.rule.category), h('td', {}, r.rule.status, r.rule.statusNote && h('div', { class: 'small muted' }, r.rule.statusNote)), h('td', { class: 'small' }, h('a', { href: r.rule.source.url, target: '_blank', rel: 'noopener noreferrer' }, r.rule.source.provision), h('div', { class: 'muted' }, r.rule.source.title)), h('td', { class: 'small' }, [r.rule.source.effectiveDate && `effective ${r.rule.source.effectiveDate}`, r.rule.source.applicationDate && `applies ${r.rule.source.applicationDate}`, `reviewed ${r.rule.lastReviewed}`].filter(Boolean).join(' · ')))))),
    h('h2', {}, 'Checks'),
    h('table', {}, h('tbody', {}, c.checks.map((k: Json) => h('tr', {}, h('td', {}, h('code', {}, k.id)), h('td', {}, k.title), h('td', {}, `${k.mode} / ${k.kind}`), h('td', { class: 'small muted' }, `max automated conclusion: ${k.conclusionCeiling}`))))),
    h('h2', {}, 'Connectors'),
    h('table', {}, h('tbody', {}, c.connectors.map((k: Json) => h('tr', {}, h('td', {}, k.title), h('td', {}, pill(k.status === 'implemented' ? 'r-passed' : 'r-not_tested', k.status)), h('td', { class: 'small' }, k.access), h('td', { class: 'small muted' }, k.notes))))),
  );
}

async function changesScreen() {
  const proposals = await api('GET', '/rule-changes');
  const msg = h('div');
  const isMaintainer = state.me.user.platformRole === 'registry_maintainer';
  return h(
    'div',
    {},
    h('h1', {}, 'Regulatory changes'),
    h('p', { class: 'muted' }, 'Rule-pack updates never activate directly. Each produces a reviewable diff and impact assessment. Approval supersedes old versions and marks pinned assessments eligible for reassessment; their stored reports are preserved.'),
    msg,
    isMaintainer && h('button', { onclick: async () => { try { const r = await api('POST', '/rule-changes/sync'); msg.replaceChildren(h('p', { class: 'notice' }, JSON.stringify(r))); render(); } catch (e) { msg.replaceChildren(errorBox(e)); } } }, 'Check rule packs for changes'),
    proposals.length === 0 && h('p', { class: 'muted' }, 'No proposals.'),
    proposals.map((p: Json) =>
      h(
        'div',
        { class: 'card' },
        h('div', { class: 'row' }, h('strong', {}, p.id), pill(p.status === 'pending' ? 'r-inconclusive' : p.status === 'approved' ? 'r-passed' : 'r-not_tested', p.status), h('span', { class: 'muted small' }, `${fmt(p.createdAt)} by ${p.createdBy}`)),
        h('p', {}, p.impact.summary),
        p.changes.map((c: Json) =>
          h('details', {}, h('summary', {}, `${c.kind} ${c.ruleId} ${c.fromVersion ?? '∅'} → ${c.toVersion ?? '∅'}${c.material ? ' · material' : ''}`),
            c.warnings.map((w: string) => h('div', { class: 'error' }, w)),
            h('table', {}, h('tbody', {}, c.fields.map((fd: Json) => h('tr', {}, h('td', {}, h('code', {}, fd.path)), h('td', { class: 'diff-del small' }, JSON.stringify(fd.before)), h('td', { class: 'diff-add small' }, JSON.stringify(fd.after)))))),
            h('div', { class: 'small muted' }, `Impact: ${JSON.stringify(p.impact.rules[c.ruleId] ?? {})}`),
          ),
        ),
        isMaintainer && p.status === 'pending' && h('div', { class: 'row', style: 'margin-top:8px' },
          h('button', { class: 'primary', onclick: async () => { try { await api('POST', `/rule-changes/${p.id}/approve`, { note: 'Reviewed in dashboard' }); render(); } catch (e) { msg.replaceChildren(errorBox(e)); } } }, 'Approve & activate'),
          h('button', { class: 'danger', onclick: async () => { await api('POST', `/rule-changes/${p.id}/reject`, { note: 'Rejected in dashboard' }); render(); } }, 'Reject'),
        ),
      ),
    ),
  );
}

async function auditScreen() {
  const [assessments, log] = await Promise.all([api('GET', '/assessments'), api('GET', '/audit-log').catch((e) => ({ error: e }))]);
  return h(
    'div',
    {},
    h('h1', {}, 'Audit history & exports'),
    h('h2', {}, 'Reports'),
    h('table', {}, h('tbody', {}, assessments.filter((a: Json) => a.status === 'completed').map((a: Json) => h('tr', {}, h('td', {}, h('a', { href: `#/assessments/${a.id}` }, a.id)), h('td', {}, `${a.build.ref || '—'} ${a.build.commit ? a.build.commit.slice(0, 10) : ''}`), h('td', {}, fmt(a.finishedAt)), h('td', {}, h('button', { onclick: () => download(`/assessments/${a.id}/report.json`, `${a.id}.report.json`) }, 'JSON (legislator.report/v1)'), ' ', h('button', { onclick: () => download(`/assessments/${a.id}/report.html`, `${a.id}.report.html`) }, 'HTML')))))),
    h('h2', {}, 'Audit log'),
    log.error ? errorBox(log.error) : h('div', {},
      h('p', {}, pill(log.verification.ok ? 'r-passed' : 'r-failed', log.verification.ok ? 'hash chain verified' : `hash chain broken at ${log.verification.brokenAt}`), ` ${log.verification.entries} entries`),
      h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Time'), h('th', {}, 'Actor'), h('th', {}, 'Action'), h('th', {}, 'Target'), h('th', {}, 'Data'))), h('tbody', {}, log.entries.map((e: Json) => h('tr', {}, h('td', { class: 'small' }, fmt(e.at)), h('td', {}, e.actor), h('td', {}, e.action), h('td', { class: 'small' }, e.target), h('td', { class: 'small muted' }, JSON.stringify(e.data).slice(0, 200)))))),
    ),
  );
}

async function gateScreen(productId: string) {
  const p = await api('GET', `/products/${productId}`);
  const out = h('div');
  const check = h('form', { class: 'card', onsubmit: async (e: Event) => { e.preventDefault(); const v = formJson(e.target as HTMLFormElement); try { const g = await api('GET', `/products/${productId}/release-gate?ref=${encodeURIComponent(v.ref)}&commit=${encodeURIComponent(v.commit)}`); out.replaceChildren(h('div', { class: 'card' }, h('h2', {}, pill(g.decision === 'pass' ? 'r-passed' : 'r-failed', g.decision), g.reason), h('pre', {}, JSON.stringify(g, null, 2)))); } catch (err) { out.replaceChildren(errorBox(err)); } } },
    h('h2', {}, 'Evaluate a build'), h('div', { class: 'row' }, h('input', { name: 'ref', placeholder: 'build ref', 'aria-label': 'Build ref' }), h('input', { name: 'commit', placeholder: 'commit SHA', 'aria-label': 'Commit' }), h('button', { type: 'submit' }, 'Evaluate')));
  const exc = h('form', { class: 'card', onsubmit: async (e: Event) => { e.preventDefault(); const v = formJson(e.target as HTMLFormElement); try { await api('POST', `/products/${productId}/gate-exceptions`, { scope: { [v.kind]: v.value }, owner: v.owner, reason: v.reason, expiresAt: new Date(v.expires).toISOString() }); render(); } catch (err) { out.replaceChildren(errorBox(err)); } } },
    h('h2', {}, 'Add exception (owner, reason, scope, expiry required)'), h('div', { class: 'row' }, h('select', { name: 'kind', 'aria-label': 'Scope kind' }, ['fingerprint', 'checkId', 'ruleId'].map((k) => h('option', { value: k }, k))), h('input', { name: 'value', placeholder: 'scope value', required: 'required', 'aria-label': 'Scope value' })), h('label', {}, 'Owner'), h('input', { name: 'owner', required: 'required' }), h('label', {}, 'Reason'), h('input', { name: 'reason', required: 'required', minlength: '10' }), h('label', {}, 'Expires'), h('input', { name: 'expires', type: 'date', required: 'required' }), h('button', { type: 'submit' }, 'Add exception'));
  return h('div', {}, h('h1', {}, `Release gate — ${p.name}`), h('p', { class: 'muted' }, 'Release assessments attach to an exact build. HCG systems can call GET /api/v1/products/:id/release-gate?ref=…&commit=… and configure which verified findings block a release.'), h('h2', {}, 'Policy'), h('pre', {}, JSON.stringify(p.gatePolicy, null, 2)), check, exc, out);
}

// ------------------------------------------------------------------ router
async function render() {
  window.clearTimeout(pollTimer);
  const root = document.getElementById('app')!;
  const hash = location.hash || '#/products';
  try {
    if (!state.meta) state.meta = await api('GET', '/meta');
    if (!state.token) {
      root.replaceChildren(await loginScreen());
      return;
    }
    if (!state.me) state.me = await api('GET', '/me');
    const role = state.me.organizations.find((o: Json) => o.orgId === state.org)?.role;
    if (role) state.me.role = role;
    const [, page, id] = hash.split('/');
    const screens: Record<string, () => Promise<HTMLElement>> = {
      products: () => (id ? productScreen(id) : productsScreen()),
      assess: () => assessSetupScreen(id),
      assessments: async () => (id ? assessmentScreen(id) : h('div', {}, h('h1', {}, 'Assessments & scan progress'), assessmentsTable(await api('GET', '/assessments')))),
      findings: () => (id ? findingScreen(id) : findingsScreen()),
      review: reviewScreen,
      remediation: remediationScreen,
      coverage: coverageScreen,
      changes: changesScreen,
      audit: auditScreen,
      gate: () => gateScreen(id),
      login: async () => {
        location.hash = '#/products';
        return h('div');
      },
    };
    const content = await (screens[page] ?? screens.products)();
    root.replaceChildren(layout(content));
    document.getElementById('main')?.querySelector('h1')?.setAttribute('tabindex', '-1');
  } catch (e) {
    root.replaceChildren(state.token ? layout(errorBox(e)) : errorBox(e));
  }
}
window.addEventListener('hashchange', render);
render();
