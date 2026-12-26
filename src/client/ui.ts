/**
 * The Legislator ★ client UI — one dependency-free interface shared by the web dashboard, the
 * desktop app (macOS, Windows) and the mobile app (iOS, Android). Platform differences
 * (transport, credential storage, folder selection, local runner, report sharing) live behind
 * the Platform adapter; the compliance engine stays on the server and in runners.
 *
 * All data is rendered via textContent (never innerHTML) because findings and evidence contain
 * content from untrusted scanned targets.
 */
import type { Platform, LocalRunnerStatus } from './platform.ts';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

let P: Platform;
const state = {
  signedIn: false,
  org: '',
  me: null as Json,
  meta: null as Json,
  menuOpen: false,
  metaError: '',
};

// ------------------------------------------------------------------ DOM helpers
type Child = Node | string | number | null | undefined | false | Child[];
function h(tag: string, attrs: Record<string, unknown> = {}, ...children: Child[]): HTMLElement {
  const el = document.createElement(tag);
  if (tag === 'pre') el.tabIndex = 0; // scrollable: reachable and scrollable by keyboard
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

/**
 * A data table that becomes a list of cards on narrow screens (app.css, `.cards`). It is the same
 * <table> and the same data at every width: CSS changes the layout and repeats each column heading
 * as a label. Explicit ARIA roles keep the table semantics that `display: grid/block` would remove.
 *  - lead: column shown first on a card (its title);  wide: columns that take the full card width.
 */
function cards(opts: { lead?: number; wide?: number[]; id?: string; label?: string }, head: HTMLElement, body: HTMLElement): HTMLElement {
  const labels = [...head.querySelectorAll('th')].map((t) => t.textContent ?? '');
  head.setAttribute('role', 'rowgroup');
  body.setAttribute('role', 'rowgroup');
  head.querySelectorAll('tr').forEach((r) => r.setAttribute('role', 'row'));
  head.querySelectorAll('th').forEach((t) => (t.setAttribute('role', 'columnheader'), t.setAttribute('scope', 'col')));
  for (const tr of body.querySelectorAll(':scope > tr')) {
    tr.setAttribute('role', 'row');
    [...tr.children].forEach((td, i) => {
      td.setAttribute('role', 'cell');
      if (labels[i]) td.setAttribute('data-label', labels[i]);
      if (i === (opts.lead ?? 0)) td.classList.add('lead');
      else if (opts.wide?.includes(i)) td.classList.add('wide');
      if (!td.childNodes.length) td.classList.add('empty');
    });
  }
  return h('table', { class: 'cards', role: 'table', id: opts.id, 'aria-label': opts.label }, head, body);
}
const thead = (...labels: string[]) => h('thead', {}, h('tr', {}, labels.map((l) => h('th', {}, l))));

/** Filter and sort controls over a list already loaded from the API. Choices survive re-rendering. */
interface Refine<T> {
  id: string;
  noun: string;
  text: (x: T) => string;
  facets?: Array<{ key: string; label: string; of: (x: T) => string; show?: (v: string) => string }>;
  sorts: Array<{ key: string; label: string; cmp: (a: T, b: T) => number }>;
}
const refineState = new Map<string, Record<string, string>>();
function refine<T>(o: Refine<T>, items: T[], draw: (list: T[]) => HTMLElement): HTMLElement {
  if (items.length < 2) return draw(items);
  const st = refineState.get(o.id) ?? {};
  refineState.set(o.id, st);
  const out = h('div');
  const count = h('span', { class: 'small muted', role: 'status', 'aria-live': 'polite' });
  const update = () => {
    const q = (st.q ?? '').trim().toLowerCase();
    let list = items.filter((x) => (!q || o.text(x).toLowerCase().includes(q)) && (o.facets ?? []).every((f) => !st[f.key] || f.of(x) === st[f.key]));
    const sort = o.sorts.find((x) => x.key === st.sort);
    if (sort) list = [...list].sort(sort.cmp);
    count.textContent = `${list.length} of ${items.length} ${o.noun}`;
    out.replaceChildren(list.length ? draw(list) : h('p', { class: 'muted' }, `No ${o.noun} match these filters.`));
  };
  const set = (k: string) => (e: Event) => ((st[k] = (e.target as HTMLInputElement).value), update());
  const select = (key: string, label: string, options: Array<[string, string]>) =>
    h('div', {}, h('label', { for: `${o.id}-${key}` }, label), h('select', { id: `${o.id}-${key}`, onchange: set(key) }, options.map(([v, l]) => h('option', { value: v, selected: v === (st[key] ?? '') ? 'selected' : undefined }, l))));
  const bar = h(
    'div',
    { class: 'refine', role: 'search', 'aria-label': `Filter and sort ${o.noun}` },
    h('div', { class: 'grow' }, h('label', { for: `${o.id}-q` }, 'Filter by text'), h('input', { id: `${o.id}-q`, type: 'search', value: st.q ?? '', oninput: set('q'), autocomplete: 'off' })),
    (o.facets ?? []).map((f) => select(f.key, f.label, [['', 'All'], ...[...new Set(items.map(f.of))].sort().map((v): [string, string] => [v, f.show?.(v) ?? v])])),
    select('sort', 'Sort by', [['', 'Default order'], ...o.sorts.map((x): [string, string] => [x.key, x.label])]),
    count,
  );
  update();
  return h('div', {}, bar, out);
}
const SEVERITY = ['critical', 'high', 'medium', 'low', 'info'];
const byText = <T>(f: (x: T) => string) => (a: T, b: T) => f(a).localeCompare(f(b));

/** How far a requirement may be relied on. Keys come from the shared core (requirementStanding). */
const STANDING: Record<string, [string, string]> = {
  verified_requirement: ['r-passed', 'Verified authoritative requirement'],
  informational_guidance: ['r-not_tested', 'Informational guidance'],
  draft_interpretation: ['r-inconclusive', 'Draft interpretation'],
  unverified_source: ['r-inconclusive', 'Unverified source'],
  not_in_force: ['r-not_applicable', 'Superseded or not in force'],
};
const standingPill = (s: string | undefined) => pill(STANDING[s ?? '']?.[0] ?? 'r-inconclusive', STANDING[s ?? '']?.[1] ?? 'Not recorded');

// ------------------------------------------------------------------ API
class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
async function api(method: string, path: string, body?: unknown): Promise<Json> {
  const r = await P.request(method, `/api/v1${path}`, body);
  if (r.status === 401) {
    await logout();
    throw new ApiError(401, 'Session expired');
  }
  if (r.status < 200 || r.status >= 300) throw new ApiError(r.status, r.data?.error?.message ?? `HTTP ${r.status}`);
  return r.data;
}
async function publicApi(method: string, path: string, body?: unknown): Promise<Json> {
  const r = await P.requestPublic(method, `/api/v1${path}`, body);
  if (r.status < 200 || r.status >= 300) throw new ApiError(r.status, r.data?.error?.message ?? `HTTP ${r.status}`);
  return r.data;
}
/** Exports a report: download (web), save dialog (desktop) or share sheet (mobile). */
function toast(node: HTMLElement) {
  let t = document.getElementById('toast');
  if (!t) document.body.append((t = h('div', { id: 'toast', role: 'status', 'aria-live': 'polite' })));
  t.replaceChildren(node);
  window.setTimeout(() => t!.replaceChildren(), 6000);
}
async function exportReport(path: string, filename: string, status: HTMLElement = h('div')) {
  if (!status.isConnected) status = h('div');
  const show = (n: HTMLElement) => (status.isConnected ? status.replaceChildren(n) : toast(n));
  try {
    const data = await api('GET', path);
    const json = filename.endsWith('.json');
    const out = await P.exportReport(filename, json ? 'application/json' : 'text/html', json ? JSON.stringify(data, null, 2) : String(data));
    show(h('span', { class: 'small muted', role: 'status' }, out === 'cancelled' ? 'Export cancelled' : `Report ${out}: ${filename}`));
  } catch (e) {
    show(errorBox(e));
  }
}
/** Voluntary sign-out also ends the session on the server; if it is unreachable, the local copy is still removed. */
async function signOut() {
  await Promise.race([P.request('POST', '/api/v1/auth/sign-out').catch(() => undefined), new Promise((r) => setTimeout(r, 3000))]);
  await logout();
}
async function logout() {
  await P.signOut();
  state.signedIn = false;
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
  ['#/runners', 'Runners'],
  ['#/coverage', 'Standards & jurisdictions'],
  ['#/changes', 'Regulatory changes'],
  ['#/audit', 'Audit history & exports'],
];
const LEGAL_NOTICE = 'The Legislator supports compliance work. It is not legal advice and does not replace a qualified lawyer. A result here is not a certification.';
const isDevAuth = () => state.meta?.authMode === 'local-dev';
function devBanner() {
  return isDevAuth() && h('div', { class: 'devbanner', role: 'note' }, 'Development sign-in — not for production. HCG Identity is not connected.');
}
function layout(content: HTMLElement): HTMLElement {
  const hash = location.hash || '#/products';
  const nav = P.desktop ? [...NAV.slice(0, 5), ['#/computer', 'This computer'] as [string, string], ...NAV.slice(5)] : NAV;
  const toggle = () => {
    state.menuOpen = !state.menuOpen;
    document.querySelector('.shell')?.classList.toggle('menu-open', state.menuOpen);
  };
  return h(
    'div',
    { class: `shell platform-${P.kind}${state.menuOpen ? ' menu-open' : ''}` },
    h(
      'header',
      { class: 'topbar' },
      h('button', { class: 'menu-btn', 'aria-label': 'Menu', 'aria-expanded': String(state.menuOpen), onclick: toggle }, '☰'),
      h('div', { class: 'brand' }, STAR(), h('span', {}, 'The Legislator ★')),
    ),
    h(
      'aside',
      {},
      h('div', { class: 'brand' }, STAR(), h('span', {}, 'The Legislator ★')),
      h('div', { class: 'endorse' }, 'a Hakmi Capital Group production'),
      h('nav', { 'aria-label': 'Main' }, nav.map(([href, label]) => h('a', { href, class: hash.startsWith(href) ? 'active' : '', 'aria-current': hash.startsWith(href) ? 'page' : undefined, onclick: () => { state.menuOpen = false; } }, label))),
      state.me &&
        h(
          'div',
          { class: 'who' },
          h('div', {}, state.me.user.email),
          state.me.organizations.length > 1
            ? h('select', { 'aria-label': 'Organization', onchange: async (e: Event) => { state.org = (e.target as HTMLSelectElement).value; await P.setOrganization(state.org); render(); } }, state.me.organizations.map((o: Json) => h('option', { value: o.orgId, selected: o.orgId === state.org ? 'selected' : undefined }, `${o.orgName} (${o.role})`)))
            : h('div', {}, `${state.me.organizations[0]?.orgName ?? ''} · ${state.me.role}`),
          h('div', { class: 'row', style: 'margin-top:8px' }, h('button', { onclick: signOut }, 'Sign out')),
          h('p', { class: 'small muted' }, `${P.label} · credentials: ${P.credentialStore}`),
          isDevAuth() && h('p', { class: 'small devtag' }, 'Development sign-in'),
        ),
    ),
    h('main', { id: 'main' }, devBanner(), content, h('footer', { class: 'small muted' }, LEGAL_NOTICE)),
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
    cards(
      { wide: [1, 7], label: 'Coverage by check family' },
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
  const msg = h('div');
  const users: Json[] = state.meta ? await publicApi('GET', '/dev/users').catch(() => []) : [];
  const current = await P.serverUrl();
  const serverForm =
    P.needsServerUrl &&
    h(
      'form',
      {
        class: 'card',
        onsubmit: async (e: Event) => {
          e.preventDefault();
          try {
            await P.setServerUrl(formJson(e.target as HTMLFormElement).server);
            state.meta = null;
            render();
          } catch (err) {
            msg.replaceChildren(errorBox(err));
          }
        },
      },
      h('label', { for: 'srv' }, 'Legislator server'),
      h('div', { class: 'row' }, h('input', { id: 'srv', name: 'server', value: current, placeholder: 'https://legislator.example', required: 'required', inputmode: 'url', autocomplete: 'url' }), h('button', { type: 'submit' }, 'Connect')),
      h('p', { class: 'small muted' }, 'HTTPS is required. Plain HTTP is accepted only for local development hosts (localhost, 127.0.0.1, Android emulator 10.0.2.2).'),
    );
  const passcode = state.meta?.developmentPasscodeRequired ? (h('input', { id: 'devpass', type: 'password', autocomplete: 'off' }) as HTMLInputElement) : null;
  const pick = async (email: string) => {
    try {
      await P.signInDevelopment(email, passcode?.value);
      state.signedIn = true;
      state.me = await api('GET', '/me');
      state.org = state.me.organizations[0]?.orgId ?? '';
      await P.setOrganization(state.org);
      location.hash = '#/products';
      render();
    } catch (e) {
      msg.replaceChildren(errorBox(e));
    }
  };
  const devAvailable = state.meta?.authMode === 'local-dev';
  return h(
    'div',
    { class: 'login card' },
    h('div', { class: 'brand' }, STAR(), h('span', {}, 'The Legislator ★')),
    h('div', { class: 'endorse' }, 'a Hakmi Capital Group production'),
    h('p', { class: 'small muted' }, `${P.label} · credentials stored in ${P.credentialStore}`),
    serverForm,
    msg,
    !state.meta && h('p', { class: 'muted' }, P.needsServerUrl ? 'Connect to a Legislator server to continue.' : 'Server unavailable.'),
    state.metaError && errorBox(new Error(`Could not reach the server: ${state.metaError}`)),
    state.meta &&
      h(
        'div',
        {},
        h('h2', {}, 'Sign in'),
        h('button', { disabled: 'disabled', title: 'Pending verified HCG Identity contracts' }, 'Sign in with HCG Identity (planned — not yet connected)'),
        devAvailable
          ? h(
              'div',
              { class: 'devzone' },
              h('div', { class: 'devbanner', role: 'note' }, 'Development sign-in — not for production. Seeded local identities only; the server refuses this in production mode.'),
              passcode && h('div', {}, h('label', { for: 'devpass' }, 'Development passcode (set by the person running this server)'), passcode),
              h('table', {}, h('tbody', {}, users.map((u: Json) => h('tr', {}, h('td', {}, u.email, h('div', { class: 'small muted' }, `${u.role} · ${u.org}`)), h('td', { style: 'text-align:right' }, h('button', { onclick: () => pick(u.email), 'data-email': u.email, 'aria-label': `Sign in as ${u.email}` }, 'Sign in')))))),
            )
          : h('p', { class: 'muted' }, 'This server does not offer development sign-in, and HCG Identity is not yet integrated.'),
      ),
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
    refine<Json>(
      {
        id: 'products',
        noun: 'products',
        text: (p) => `${p.name} ${p.description ?? ''} ${p.profile.markets.served.join(' ')} ${p.profile.productTypes.join(' ')}`,
        sorts: [
          { key: 'name', label: 'Name', cmp: byText((p) => p.name) },
          { key: 'updated', label: 'Recently updated', cmp: (a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) },
          { key: 'components', label: 'Most components', cmp: (a, b) => b.components.length - a.components.length },
        ],
      },
      products,
      (list) => cards({ label: 'Products' }, h('thead', {}, h('tr', {}, h('th', {}, 'Product'), h('th', {}, 'Markets'), h('th', {}, 'Types'), h('th', {}, 'Components'), h('th', {}, 'Updated'))), h('tbody', {}, list.map((p: Json) => h('tr', {}, h('td', {}, h('a', { href: `#/products/${p.id}` }, p.name)), h('td', {}, `${p.profile.markets.served.join(', ') || 'unknown'} (${p.profile.markets.completeness})`), h('td', {}, p.profile.productTypes.join(', ') || 'unknown'), h('td', {}, p.components.length), h('td', {}, fmt(p.updatedAt)))))),
    ),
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
    cards({ lead: 1, wide: [3], label: 'System inventory' }, h('thead', {}, h('tr', {}, h('th', {}, 'Kind'), h('th', {}, 'Name'), h('th', {}, 'Environment'), h('th', {}, 'Location'))), h('tbody', {}, p.components.map((c: Json) => h('tr', {}, h('td', {}, c.kind), h('td', {}, c.name), h('td', {}, c.environment), h('td', {}, c.location))))),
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
  return cards({ wide: [2, 3], label: 'Assessments' }, h('thead', {}, h('tr', {}, h('th', {}, 'Assessment'), h('th', {}, 'Status'), h('th', {}, 'Environment / build'), h('th', {}, 'Coverage'), h('th', {}, 'Created'))), h('tbody', {}, list.map((a) => h('tr', {}, h('td', {}, h('a', { href: `#/assessments/${a.id}` }, a.id), a.reassessmentEligible && h('div', {}, pill('r-inconclusive', 'eligible for reassessment'))), h('td', {}, a.status), h('td', {}, `${a.environment} · ${a.build.ref || '—'} ${a.build.commit ? a.build.commit.slice(0, 10) : ''}`), h('td', {}, a.coverage ? coverageBar(a.coverage.totals) : '—'), h('td', {}, fmt(a.createdAt))))));
}

function runnerLabel(r: Json): string {
  if (!r) return 'not yet assigned';
  const pa = r.platform && r.arch ? `${r.platform}/${r.arch}` : r.platform;
  const where = [r.kind, pa, r.version && `v${r.version}`, r.label && r.label !== pa && !String(r.name).includes(r.label) ? r.label : ''].filter(Boolean).join(' · ');
  return `${r.name} (${where})`;
}
function mobileScanNotice() {
  return (P.kind === 'ios' || P.kind === 'android') && h('p', { class: 'notice' }, 'Scans run on a server or desktop runner, not on this phone. You can close the app; the assessment continues on the runner and its progress is here when you return.');
}

async function assessSetupScreen(productId: string) {
  const [p, runners] = await Promise.all([api('GET', `/products/${productId}`), api('GET', '/runners')]);
  const local = P.desktop ? await P.desktop.runnerStatus() : null;
  const usable = runners.filter((r: Json) => !r.revoked);
  const msg = h('div');
  const repoInput = h('input', { id: 'repo', name: 'repo' }) as HTMLInputElement;
  const repoHint = h('span', { class: 'small muted' });
  const pickBtn = P.desktop && h('button', { type: 'button', onclick: async () => { const dir = await P.desktop!.pickRepository(); if (dir) { repoInput.value = dir; runnerSelect.value = local?.runnerId ?? runnerSelect.value; syncRunner(); } } }, 'Choose folder…');
  const defaultRunner = local?.runnerId && usable.some((r: Json) => r.id === local.runnerId) ? local.runnerId : usable[0]?.id;
  const runnerSelect = h('select', { id: 'runner', name: 'runnerId', onchange: () => syncRunner() }, usable.map((r: Json) => h('option', { value: r.id, selected: r.id === defaultRunner ? 'selected' : undefined }, `${r.name} — ${r.kind}${r.online ? '' : ' (offline)'}${local?.runnerId === r.id ? ' · this computer' : ''}`))) as HTMLSelectElement;
  const runnerInfo = h('div', { class: 'small muted' });
  const privateBox = h('label', {}, h('input', { type: 'checkbox', name: 'allowPrivate', style: 'width:auto' }), ' Allow private-network targets (development fixtures only)');
  function syncRunner() {
    const r = usable.find((x: Json) => x.id === runnerSelect.value);
    const repoOk = !!r?.capabilities?.repository;
    repoInput.disabled = !repoOk;
    repoHint.textContent = !r ? '' : repoOk ? (r.kind === 'embedded' ? '(must be under the server’s configured roots)' : '(must be under the runner’s allowed folders)') : '(this runner does not inspect repositories)';
    privateBox.style.display = r?.capabilities?.privateTargets ? '' : 'none';
    runnerInfo.replaceChildren(r ? `${runnerLabel(r)} · ${r.online ? 'online' : 'offline — the job waits until it connects'} · capabilities: ${Object.entries(r.capabilities ?? {}).filter(([, v]) => v).map(([k]) => k).join(', ')}` : 'No runner available. Register a runner (desktop app or CLI) or enable the server runner.');
  }
  syncRunner();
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
          if (f.repo?.trim()) scope.repository = { path: f.repo.trim() };
          scope.storage = f.storage.trim() ? JSON.parse(f.storage) : [];
          const a = await api('POST', '/assessments', { productId, scope, runnerId: runnerSelect.value || 'embedded' });
          location.hash = `#/assessments/${a.id}`;
        } catch (err) {
          msg.replaceChildren(errorBox(err));
        }
      },
    },
    h('h1', {}, `Assessment setup — ${p.name}`),
    h('p', { class: 'notice' }, 'Only scan targets you are authorized to test. The crawler stays within the hosts listed below, refuses private network addresses unless the runner permits them, never executes page scripts, and treats all scanned content as untrusted data.'),
    mobileScanNotice(),
    msg,
    h('div', { class: 'grid2' },
      h('div', { class: 'card' },
        h('h2', {}, 'Runner'),
        h('label', { for: 'runner' }, 'Where the scan runs'), runnerSelect, runnerInfo,
        h('h2', {}, 'Scope'),
        h('label', { for: 'urls' }, 'Website start URLs (space separated)'), h('textarea', { id: 'urls', name: 'urls', style: 'min-height:60px', inputmode: 'url' }),
        h('label', { for: 'hosts' }, 'Allowed hosts (defaults to start URL hosts)'), h('input', { id: 'hosts', name: 'hosts' }),
        h('label', {}, h('input', { type: 'checkbox', name: 'robots', checked: 'checked', style: 'width:auto' }), ' Respect robots.txt'),
        h('label', {}, h('input', { type: 'checkbox', name: 'probes', checked: 'checked', style: 'width:auto' }), ' Probe well-known sensitive paths (/.env, /.git/HEAD, …; bodies never stored)'),
        h('label', { for: 'repo' }, 'Repository path ', repoHint), h('div', { class: 'row' }, repoInput, pickBtn),
        h('label', { for: 'storage' }, 'Storage targets (JSON array of {name, endpoint, intendedVisibility, expectedPublicContent, protectedKeys})'), h('textarea', { id: 'storage', name: 'storage', placeholder: '[{"name":"assets","endpoint":"https://bucket.s3.eu-north-1.amazonaws.com/","intendedVisibility":"public","expectedPublicContent":["image/*"]}]' }),
        privateBox,
      ),
      h('div', { class: 'card' },
        h('h2', {}, 'Environment, build and budget'),
        h('label', { for: 'env' }, 'Environment'), h('select', { id: 'env', name: 'environment' }, ['test', 'staging', 'production', 'development'].map((x) => h('option', { value: x }, x))),
        h('label', { for: 'bref' }, 'Build reference (release/tag)'), h('input', { id: 'bref', name: 'buildRef' }),
        h('label', { for: 'commit' }, 'Commit SHA (auto-filled from repository if empty)'), h('input', { id: 'commit', name: 'commit' }),
        h('label', { for: 'mp' }, 'Max pages'), h('input', { id: 'mp', name: 'maxPages', type: 'number', value: '25', min: '1', max: '500' }),
        h('label', { for: 'ms' }, 'Max duration (seconds)'), h('input', { id: 'ms', name: 'maxSeconds', type: 'number', value: '120', min: '1', max: '1800' }),
        h('p', { class: 'small muted' }, 'The assessment pins the currently active rule versions. Later rule changes never rewrite this assessment; they make it eligible for reassessment.'),
        h('button', { class: 'primary', type: 'submit', id: 'create-assessment' }, 'Request assessment'),
      ),
    ),
  );
}

let pollTimer: number | undefined;
function progressView(a: Json) {
  const pr = a.progress ?? {};
  const phase = pr.phase === 'waiting_for_runner' ? 'Waiting for the runner to claim this job' : (pr.phase ?? a.status);
  return h(
    'div',
    { class: 'card', id: 'progress' },
    h('h2', {}, 'Scan progress'),
    h('div', { class: 'row' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), h('strong', {}, phase)),
    pr.detail && h('p', { class: 'small' }, pr.detail),
    pr.pagesFetched !== undefined && h('p', { class: 'small muted' }, `Pages fetched: ${pr.pagesFetched}`),
    a.cancelRequested && h('p', { class: 'small' }, 'Cancellation requested — the runner stops at its next checkpoint.'),
  );
}
async function assessmentScreen(id: string) {
  const [a, runners] = await Promise.all([api('GET', `/assessments/${id}`), api('GET', '/runners').catch(() => [])]);
  const active = ['queued', 'running'].includes(a.status);
  if (active) pollTimer = window.setTimeout(() => location.hash.endsWith(id) && render(), 1000);
  const [findings, observations] = active ? [[], []] : await Promise.all([api('GET', `/findings?assessmentId=${id}`), api('GET', `/assessments/${id}/observations`)]);
  const exportStatus = h('div');
  const requested = runners.find((r: Json) => r.id === a.runnerTarget);
  const target = requested ? `${requested.name} — ${requested.kind}${requested.revoked ? ' (revoked)' : ''}` : a.runnerTarget === 'embedded' ? 'Server runner (embedded)' : `runner ${a.runnerTarget}`;
  return h(
    'div',
    {},
    h('h1', {}, `Assessment ${a.id}`),
    h('div', { class: 'row' },
      pill(a.status === 'completed' ? 'r-passed' : a.status === 'failed' ? 'r-failed' : 'r-inconclusive', a.status),
      h('span', { class: 'muted' }, `${a.environment} · build ${a.build.ref || '—'} ${a.build.commit || ''} · ${a.rulePins} pinned rule versions`),
      active && h('button', { class: 'danger', onclick: async () => { await api('POST', `/assessments/${id}/cancel`); render(); } }, 'Cancel scan'),
      !active && h('button', { onclick: async () => { await api('POST', `/assessments/${id}/run`); render(); } }, 'Re-run'),
      !active && h('button', { onclick: () => exportReport(`/assessments/${id}/report.json`, `${id}.report.json`, exportStatus) }, P.kind === 'ios' || P.kind === 'android' ? 'Share JSON' : 'Export JSON'),
      !active && h('button', { onclick: () => exportReport(`/assessments/${id}/report.html`, `${id}.report.html`, exportStatus) }, P.kind === 'ios' || P.kind === 'android' ? 'Share HTML' : 'Export HTML'),
    ),
    exportStatus,
    h('dl', { class: 'facts', id: 'runner-facts' },
      h('dt', {}, 'Environment'), h('dd', {}, a.environment),
      h('dt', {}, 'Requested runner'), h('dd', {}, target),
      h('dt', {}, 'Performed by'), h('dd', {}, a.runner ? runnerLabel(a.runner) : active ? 'not yet claimed' : 'not recorded'),
    ),
    active && mobileScanNotice(),
    a.reassessmentEligible && h('p', { class: 'notice' }, `Eligible for reassessment: ${a.reassessmentReason}`),
    a.error && errorBox(new Error(a.error)),
    active && progressView(a),
    a.scan && h('details', { class: 'card' }, h('summary', {}, 'Scan summary'), h('pre', {}, JSON.stringify(a.scan, null, 2))),
    h('h2', {}, 'Coverage'),
    coverageTable(a.coverage),
    !active && h('h2', {}, `Findings (${findings.length})`),
    !active && findingsList('assessment-findings', findings),
    !active && h('h2', {}, 'Technical observations'),
    !active && cards({ lead: 1, wide: [3], label: 'Technical observations' }, h('thead', {}, h('tr', {}, h('th', {}, 'Result'), h('th', {}, 'Check'), h('th', {}, 'Mode / method'), h('th', {}, 'Summary'))), h('tbody', {}, observations.map((o: Json) => h('tr', {}, h('td', {}, resultPill(o.result)), h('td', {}, h('code', {}, o.checkId), h('div', { class: 'small muted' }, familyTitle(o.family))), h('td', {}, `${o.mode} / ${o.method}`), h('td', {}, o.summary))))),
  );
}

function findingsList(id: string, list: Json[]) {
  return refine<Json>(
    {
      id,
      noun: 'findings',
      text: (f) => `${f.title} ${f.checkId} ${f.component} ${f.owner} ${familyTitle(f.family)} ${f.requirements.map((q: Json) => `${q.ruleId} ${q.jurisdiction}`).join(' ')}`,
      facets: [
        { key: 'severity', label: 'Severity', of: (f) => f.severity },
        { key: 'category', label: 'Category', of: (f) => f.category, show: (v) => CATEGORY[v] ?? v },
        { key: 'state', label: 'Review state', of: (f) => f.reviewState, show: (v) => v.replace(/_/g, ' ') },
      ],
      sorts: [
        { key: 'severity', label: 'Most severe', cmp: (a, b) => SEVERITY.indexOf(a.severity) - SEVERITY.indexOf(b.severity) },
        { key: 'newest', label: 'Newest evidence', cmp: (a, b) => String(b.collectedAt).localeCompare(String(a.collectedAt)) },
        { key: 'title', label: 'Title', cmp: byText((f) => f.title) },
        { key: 'owner', label: 'Owner', cmp: byText((f) => f.owner || '\uffff') },
      ],
    },
    list,
    findingsTable,
  );
}
function findingsTable(list: Json[]) {
  if (!list.length) return h('p', { class: 'muted' }, 'No findings. That is not a compliance certification — check coverage, untested and inconclusive items.');
  return cards({ lead: 1, wide: [0, 3], label: 'Findings' }, h('thead', {}, h('tr', {}, h('th', {}, 'Assessment category'), h('th', {}, 'Finding'), h('th', {}, 'Severity / confidence'), h('th', {}, 'Requirements'), h('th', {}, 'State / owner'))), h('tbody', {}, list.map((f) => h('tr', {}, h('td', {}, catPill(f.category)), h('td', {}, h('a', { href: `#/findings/${f.id}` }, f.title), h('div', { class: 'small muted' }, familyTitle(f.family))), h('td', {}, `${f.severity} / ${f.confidence}`), h('td', { class: 'small' }, f.requirements.map((q: Json) => h('div', {}, `${q.ruleId} v${q.ruleVersion} (${q.applicability})`))), h('td', {}, f.reviewState, h('div', { class: 'small muted' }, f.owner || 'unassigned'))))));
}

async function findingsScreen() {
  const list = await api('GET', '/findings');
  return h('div', {}, h('h1', {}, 'Findings & evidence'), h('p', { class: 'notice' }, 'Technical results and legal assessments are separate. A failed check is never automatically a confirmed violation; confirmation requires a recorded legal review by an authorized reviewer.'), findingsList('findings', list));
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
    h('p', { class: 'small muted' }, 'Only a verified authoritative requirement can support a mandatory legal release block. Every other standing is advisory until a qualified person has checked the full source.'),
    cards(
      { wide: [1, 3, 4, 6], label: 'Requirements' },
      thead('Rule', 'Standing', 'Jurisdiction', 'Source', 'Source version and dates', 'Category / rule status', 'Applicability'),
      h('tbody', {}, f.requirements.map((q: Json) => h('tr', {},
        h('td', {}, h('code', {}, `${q.ruleId} v${q.ruleVersion}`), h('div', { class: 'small' }, q.title)),
        h('td', {}, standingPill(q.standing), h('div', { class: 'small muted' }, `source checked: ${String(q.sourceVerification ?? 'none').replace('_', ' ')}`)),
        h('td', {}, q.jurisdiction),
        h('td', {}, h('a', { href: q.sourceUrl, target: '_blank', rel: 'noopener noreferrer' }, q.provision), h('div', { class: 'small muted' }, [q.sourceTitle, q.sourceAuthority].filter(Boolean).join(' · ') || 'authority not recorded')),
        h('td', { class: 'small' }, h('div', {}, q.sourceVersion || 'version not recorded'), h('div', {}, q.effectiveDate ? `effective ${q.effectiveDate}` : 'effective date not recorded'), q.applicationDate && h('div', {}, `applies from ${q.applicationDate}`), q.ruleReviewed && h('div', { class: 'muted' }, `rule reviewed ${q.ruleReviewed}`)),
        h('td', {}, `${q.sourceCategory} / ${q.ruleStatus}`),
        h('td', {}, q.applicability, h('ul', { class: 'small' }, q.applicabilityRationale.slice(0, 5).map((x: string) => h('li', {}, x)))),
      ))),
    ),
    h('h2', {}, 'Remediation and verification'),
    h('ul', {}, f.remediation.map((x: string) => h('li', {}, x))),
    h('ul', { class: 'muted' }, f.verificationSteps.map((x: string) => h('li', {}, x))),
    h('h2', {}, 'Evidence'),
    d.evidence.map((e: Json) => h('div', { class: 'card' }, h('div', {}, h('code', {}, e.id), ' ', pill('', e.kind ?? 'missing'), e.purged && pill('r-not_tested', 'purged'), h('span', { class: 'small muted' }, ` ${fmt(e.collectedAt)} · ${e.source ?? ''} · redactions ${e.redactions ?? 0}`)), h('p', {}, e.summary ?? ''), h('pre', {}, JSON.stringify(e.data ?? {}, null, 2)))),
    triage,
    legal,
    h('h2', {}, 'Audit history'),
    cards({ wide: [3], label: 'Finding history' }, thead('Time', 'Actor', 'Action', 'Details'), h('tbody', {}, d.events.map((e: Json) => h('tr', {}, h('td', {}, fmt(e.at)), h('td', {}, e.actor), h('td', {}, e.action), h('td', { class: 'small' }, JSON.stringify(e.data)))))),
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
    cards({ label: 'Rules by family and jurisdiction' }, h('thead', {}, h('tr', {}, h('th', {}, 'Family'), ...c.jurisdictions.map((j: string) => h('th', {}, j)))), h('tbody', {}, c.matrix.map((row: Json) => h('tr', {}, h('td', {}, row.title), ...row.cells.map((cell: Json) => h('td', { class: 'small' }, cell.rules ? `${cell.rules} rule(s)` : '—', cell.rules ? h('div', { class: 'muted' }, Object.entries(cell.byStatus).map(([k, v]) => `${k}:${v}`).join(' ')) : null)))))),
    h('h2', {}, 'Rules'),
    refine<Json>(
      {
        id: 'rules',
        noun: 'rules',
        text: (r) => `${r.rule.id} ${r.rule.title} ${r.rule.source.title} ${r.rule.source.provision}`,
        facets: [
          { key: 'jurisdiction', label: 'Jurisdiction', of: (r) => r.rule.jurisdiction },
          { key: 'standing', label: 'Standing', of: (r) => r.standing ?? '', show: (v) => STANDING[v]?.[1] ?? 'Not recorded' },
          { key: 'category', label: 'Category', of: (r) => r.rule.category, show: (v) => v.replace(/_/g, ' ') },
        ],
        sorts: [
          { key: 'id', label: 'Rule ID', cmp: byText((r) => r.rule.id) },
          { key: 'reviewed', label: 'Longest since review', cmp: byText((r) => r.rule.lastReviewed) },
        ],
      },
      rules,
      (list) => cards(
        { wide: [1, 4], label: 'Rules' },
        thead('Rule', 'Standing', 'Jurisdiction', 'Category', 'Source', 'Dates'),
        h('tbody', {}, list.map((r: Json) => h('tr', {},
          h('td', {}, h('code', {}, `${r.rule.id} v${r.rule.version}`), h('div', { class: 'small' }, r.rule.title)),
          h('td', {}, standingPill(r.standing), h('div', { class: 'small muted' }, `status ${r.rule.status}${r.rule.statusNote ? ` — ${r.rule.statusNote}` : ''}`)),
          h('td', {}, r.rule.jurisdiction),
          h('td', {}, r.rule.category.replace(/_/g, ' ')),
          h('td', { class: 'small' }, h('a', { href: r.rule.source.url, target: '_blank', rel: 'noopener noreferrer' }, r.rule.source.provision), h('div', { class: 'muted' }, `${r.rule.source.title} · ${r.rule.source.authority}`)),
          h('td', { class: 'small' }, [r.rule.source.effectiveDate ? `effective ${r.rule.source.effectiveDate}` : 'effective date not recorded', r.rule.source.applicationDate && `applies ${r.rule.source.applicationDate}`, `reviewed ${r.rule.lastReviewed}`].filter(Boolean).join(' · ')),
        ))),
      ),
    ),
    h('h2', {}, 'Checks'),
    cards({ wide: [1, 3], label: 'Checks' }, thead('Check', 'Title', 'Mode', 'Limit'), h('tbody', {}, c.checks.map((k: Json) => h('tr', {}, h('td', {}, h('code', {}, k.id)), h('td', {}, k.title), h('td', {}, `${k.mode} / ${k.kind}`), h('td', { class: 'small muted' }, `max automated conclusion: ${k.conclusionCeiling}`))))),
    h('h2', {}, 'Connectors'),
    cards({ wide: [2, 3], label: 'Connectors' }, thead('Connector', 'Status', 'Access', 'Notes'), h('tbody', {}, c.connectors.map((k: Json) => h('tr', {}, h('td', {}, k.title), h('td', {}, pill(k.status === 'implemented' ? 'r-passed' : 'r-not_tested', k.status)), h('td', { class: 'small' }, k.access), h('td', { class: 'small muted' }, k.notes))))),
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
            cards({ wide: [1, 2], label: 'Changed fields' }, thead('Field', 'Before', 'After'), h('tbody', {}, c.fields.map((fd: Json) => h('tr', {}, h('td', {}, h('code', {}, fd.path)), h('td', { class: 'diff-del small' }, JSON.stringify(fd.before)), h('td', { class: 'diff-add small' }, JSON.stringify(fd.after)))))),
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
    cards({ wide: [3], label: 'Completed assessment reports' }, thead('Assessment', 'Build', 'Finished', 'Export'), h('tbody', {}, assessments.filter((a: Json) => a.status === 'completed').map((a: Json) => h('tr', {}, h('td', {}, h('a', { href: `#/assessments/${a.id}` }, a.id)), h('td', {}, `${a.build.ref || '—'} ${a.build.commit ? a.build.commit.slice(0, 10) : ''}`), h('td', {}, fmt(a.finishedAt)), h('td', {}, h('button', { onclick: () => exportReport(`/assessments/${a.id}/report.json`, `${a.id}.report.json`) }, 'JSON (legislator.report/v1)'), ' ', h('button', { onclick: () => exportReport(`/assessments/${a.id}/report.html`, `${a.id}.report.html`) }, 'HTML')))))),
    h('h2', {}, 'Audit log'),
    log.error ? errorBox(log.error) : h('div', {},
      h('p', {}, pill(log.verification.ok ? 'r-passed' : 'r-failed', log.verification.ok ? 'hash chain verified' : `hash chain broken at ${log.verification.brokenAt}`), ` ${log.verification.entries} entries`),
      cards({ lead: 2, wide: [3, 4], label: 'Audit log' }, h('thead', {}, h('tr', {}, h('th', {}, 'Time'), h('th', {}, 'Actor'), h('th', {}, 'Action'), h('th', {}, 'Target'), h('th', {}, 'Data'))), h('tbody', {}, log.entries.map((e: Json) => h('tr', {}, h('td', { class: 'small' }, fmt(e.at)), h('td', {}, e.actor), h('td', {}, e.action), h('td', { class: 'small' }, e.target), h('td', { class: 'small muted' }, JSON.stringify(e.data).slice(0, 200)))))),
    ),
  );
}

async function gateScreen(productId: string) {
  const p = await api('GET', `/products/${productId}`);
  const out = h('div');
  const check = h('form', { class: 'card', onsubmit: async (e: Event) => { e.preventDefault(); const v = formJson(e.target as HTMLFormElement); try { const g = await api('GET', `/products/${productId}/release-gate?ref=${encodeURIComponent(v.ref)}&commit=${encodeURIComponent(v.commit)}`); out.replaceChildren(h('div', { class: 'card' }, h('h2', {}, pill(g.decision === 'pass' ? 'r-passed' : 'r-failed', g.decision), g.reason), h('pre', {}, JSON.stringify(g, null, 2)))); } catch (err) { out.replaceChildren(errorBox(err)); } } },
    h('h2', {}, 'Evaluate a build'), h('div', { class: 'row' }, h('input', { name: 'ref', placeholder: 'build ref', 'aria-label': 'Build ref' }), h('input', { name: 'commit', placeholder: 'commit SHA', 'aria-label': 'Commit' }), h('button', { type: 'submit' }, 'Evaluate')));
  const exc = h('form', { class: 'card', onsubmit: async (e: Event) => { e.preventDefault(); const v = formJson(e.target as HTMLFormElement); try { await api('POST', `/products/${productId}/gate-exceptions`, { scope: { [v.kind]: v.value }, owner: v.owner, reason: v.reason, expiresAt: new Date(v.expires).toISOString() }); render(); } catch (err) { out.replaceChildren(errorBox(err)); } } },
    h('h2', {}, 'Add exception (owner, reason, scope, expiry required)'), h('div', { class: 'row' }, h('select', { name: 'kind', 'aria-label': 'Scope kind' }, ['fingerprint', 'checkId', 'ruleId'].map((k) => h('option', { value: k }, k))), h('input', { name: 'value', placeholder: 'scope value', required: 'required', 'aria-label': 'Scope value' })), h('label', { for: 'xo' }, 'Owner'), h('input', { id: 'xo', name: 'owner', required: 'required' }), h('label', { for: 'xr' }, 'Reason'), h('input', { id: 'xr', name: 'reason', required: 'required', minlength: '10' }), h('label', { for: 'xe' }, 'Expires'), h('input', { id: 'xe', name: 'expires', type: 'date', required: 'required' }), h('button', { type: 'submit' }, 'Add exception'));
  return h('div', {}, h('h1', {}, `Release gate — ${p.name}`), h('p', { class: 'muted' }, 'Release assessments attach to an exact build. HCG systems can call GET /api/v1/products/:id/release-gate?ref=…&commit=… and configure which verified findings block a release.'), h('h2', {}, 'Policy'), h('pre', {}, JSON.stringify(p.gatePolicy, null, 2)), check, exc, out);
}

function can(perm: string): boolean {
  return !!state.meta?.permissions?.[state.me?.role]?.includes(perm);
}

async function runnersScreen() {
  const runners = await api('GET', '/runners');
  const msg = h('div');
  const register =
    can('runner:manage') &&
    h(
      'form',
      {
        class: 'card',
        onsubmit: async (e: Event) => {
          e.preventDefault();
          const f = formJson(e.target as HTMLFormElement);
          try {
            const r = await api('POST', '/runners', { name: f.name, kind: 'standalone', label: f.label, capabilities: { website: true, storage: true, repository: f.repository === 'on', privateTargets: false } });
            msg.replaceChildren(h('div', { class: 'card' }, h('h3', {}, `Runner ${r.runner.name} registered`), h('p', { class: 'notice' }, r.note), h('p', {}, 'Token (shown once — put it in a secret manager and start the runner with LEGISLATOR_RUNNER_TOKEN):'), h('pre', { class: 'token' }, r.token)));
          } catch (err) {
            msg.replaceChildren(errorBox(err));
          }
        },
      },
      h('h2', {}, 'Register a standalone runner'),
      h('p', { class: 'small muted' }, 'Standalone runners run the CLI (`legislator runner`) on a server or CI machine. They need only outbound HTTPS to this server.'),
      h('label', { for: 'rn' }, 'Name'), h('input', { id: 'rn', name: 'name', required: 'required', minlength: '2' }),
      h('label', { for: 'rl' }, 'Label (location / environment)'), h('input', { id: 'rl', name: 'label' }),
      h('label', {}, h('input', { type: 'checkbox', name: 'repository', style: 'width:auto' }), ' May inspect repositories (within the runner’s own --allow-root folders)'),
      h('button', { type: 'submit' }, 'Register runner'),
    );
  return h(
    'div',
    {},
    h('h1', {}, 'Runners'),
    h('p', { class: 'muted' }, 'Runners execute scans and send redacted inputs to this server for evaluation with the pinned rules. The server runner, standalone CLI runners and desktop apps all use the same versioned job contracts (legislator.runner-job/v1, legislator.runner-result/v1).'),
    (P.kind === 'ios' || P.kind === 'android') && h('p', { class: 'notice' }, 'Phones are not runners: iOS and Android suspend background apps, so continuous monitoring and heavy scans run on a desktop or server runner.'),
    msg,
    cards({ id: 'runners', wide: [3], label: 'Runners' }, thead('Runner', 'Kind', 'Platform', 'Capabilities', 'Status', 'Actions'),
      h('tbody', {}, runners.map((r: Json) => h('tr', {},
        h('td', {}, r.name, r.label && h('div', { class: 'small muted' }, r.label)),
        h('td', {}, r.kind),
        h('td', {}, [r.platform, r.arch].filter(Boolean).join('/') || '—', r.version && h('div', { class: 'small muted' }, `v${r.version}`)),
        h('td', { class: 'small' }, Object.entries(r.capabilities ?? {}).filter(([, v]) => v).map(([k]) => k).join(', ')),
        h('td', {}, r.revoked ? pill('r-failed', 'revoked') : r.online ? pill('r-passed', 'online') : pill('r-not_tested', 'offline'), r.lastSeenAt && h('div', { class: 'small muted' }, `seen ${fmt(r.lastSeenAt)}`)),
        h('td', {}, can('runner:manage') && r.kind !== 'embedded' && !r.revoked && h('button', { class: 'danger', onclick: async () => { try { await api('DELETE', `/runners/${r.id}`); render(); } catch (err) { msg.replaceChildren(errorBox(err)); } } }, 'Revoke')),
      )))),
    register,
  );
}

/** Desktop only: local folders, this computer's runner, and a local repository scan. */
async function computerScreen() {
  const d = P.desktop;
  if (!d) return h('div', {}, h('h1', {}, 'This computer'), h('p', { class: 'muted' }, 'Local folders and scans are available in the desktop app (macOS, Windows).'));
  const st: LocalRunnerStatus = await d.runnerStatus();
  if (st.running || st.currentJob) pollTimer = window.setTimeout(() => location.hash === '#/computer' && render(), 1500);
  const products = await api('GET', '/products');
  const msg = h('div');
  const guard = (fn: () => Promise<unknown>) => async () => {
    try {
      await fn();
      render();
    } catch (e) {
      msg.replaceChildren(errorBox(e));
    }
  };
  const scanForm = h(
    'form',
    {
      class: 'card',
      id: 'local-scan',
      onsubmit: async (e: Event) => {
        e.preventDefault();
        const f = formJson(e.target as HTMLFormElement);
        try {
          if (!st.runnerId || !st.running) throw new Error('Enable this computer as a runner first.');
          const a = await api('POST', '/assessments', { productId: f.product, runnerId: st.runnerId, scope: { environment: f.environment, build: { ref: '', commit: '', artifact: '' }, repository: { path: f.root }, storage: [], budget: { maxPages: 1, maxDurationMs: 300_000 }, allowPrivateNetwork: false } });
          location.hash = `#/assessments/${a.id}`;
        } catch (err) {
          msg.replaceChildren(errorBox(err));
        }
      },
    },
    h('h2', {}, 'Scan a local repository'),
    h('p', { class: 'small muted' }, 'Runs the supported repository checks on this computer: third-party SDK inventory, AI SDK inventory, declared app permissions (Android/iOS manifests) and data-deletion signals. Only redacted, structured inspection results are sent to the server for evaluation; source files are not uploaded.'),
    h('label', { for: 'lp' }, 'Product'), h('select', { id: 'lp', name: 'product', required: 'required' }, products.map((p: Json) => h('option', { value: p.id }, p.name))),
    h('label', { for: 'lr' }, 'Folder'), h('select', { id: 'lr', name: 'root', required: 'required' }, st.allowedRoots.map((r) => h('option', { value: r }, r))),
    h('label', { for: 'le' }, 'Environment'), h('select', { id: 'le', name: 'environment' }, ['development', 'test', 'staging', 'production'].map((x) => h('option', { value: x }, x))),
    h('button', { class: 'primary', type: 'submit', disabled: st.allowedRoots.length && st.running && products.length ? undefined : 'disabled' }, 'Scan on this computer'),
  );
  return h(
    'div',
    {},
    h('h1', {}, 'This computer'),
    h('p', { class: 'muted' }, `${d.platformName} · runner token stored in ${st.credentialStore}`),
    msg,
    h('div', { class: 'grid2' },
      h('div', { class: 'card' },
        h('h2', {}, 'Permitted folders'),
        h('p', { class: 'small muted' }, 'The local runner can read only folders you choose here, enforced on this computer regardless of what the server requests. Choosing a folder does not upload it.'),
        st.allowedRoots.length ? h('ul', { id: 'roots' }, st.allowedRoots.map((r) => h('li', {}, h('code', {}, r), ' ', h('button', { onclick: guard(() => d.removeRoot(r)) }, 'Remove')))) : h('p', { class: 'muted' }, 'No folders permitted yet.'),
        h('button', { id: 'add-folder', onclick: guard(() => d.pickRepository()) }, 'Add repository folder…'),
      ),
      h('div', { class: 'card', id: 'local-runner' },
        h('h2', {}, 'Desktop runner'),
        h('p', {}, st.running ? pill('r-passed', 'running') : pill('r-not_tested', 'stopped'), ' ', st.runnerName ?? 'not registered'),
        st.currentJob && h('p', { class: 'small' }, `Job ${st.currentJob.jobId}: ${st.currentJob.phase}${st.currentJob.detail ? ` — ${st.currentJob.detail}` : ''}`),
        st.lastResult && h('p', { class: 'small muted' }, `Last job ${st.lastResult.jobId}: ${st.lastResult.status}${st.lastResult.error ? ` (${st.lastResult.error})` : ''}`),
        st.error && errorBox(new Error(st.error)),
        h('p', { class: 'small muted' }, 'While running, this app polls the server for jobs assigned to this computer. Registering requires the runner:manage permission (enforced by the server). The runner token is separate from your sign-in and kept in: ' + st.credentialStore + '.'),
        h('div', { class: 'row' },
          st.running ? h('button', { onclick: guard(() => d.disableRunner()) }, 'Stop runner') : h('button', { class: 'primary', id: 'enable-runner', onclick: guard(() => d.enableRunner()) }, st.runnerId ? 'Start runner' : 'Register and start runner'),
          st.currentJob && h('button', { class: 'danger', onclick: guard(() => d.cancelCurrentJob()) }, 'Stop current job'),
        ),
      ),
    ),
    scanForm,
  );
}

// ------------------------------------------------------------------ router
let lastHash = '';
async function render() {
  window.clearTimeout(pollTimer);
  const navigated = location.hash !== lastHash;
  lastHash = location.hash;
  const root = document.getElementById('app')!;
  const hash = location.hash || '#/products';
  try {
    state.metaError = '';
    if (!state.meta && (await P.serverUrl())) state.meta = await publicApi('GET', '/meta').catch((e) => ((state.metaError = (e as Error).message), null));
    state.signedIn = state.signedIn || (await P.signedIn());
    if (!state.meta || !state.signedIn) {
      root.replaceChildren(await loginScreen());
      return;
    }
    if (!state.me) {
      state.me = await api('GET', '/me');
      state.org = (await P.organization()) || state.me.organizations[0]?.orgId || '';
      await P.setOrganization(state.org);
    }
    const role = state.me.organizations.find((o: Json) => o.orgId === state.org)?.role;
    if (role) state.me.role = role;
    const [, page, id] = hash.split('/');
    const screens: Record<string, () => Promise<HTMLElement>> = {
      products: () => (id ? productScreen(id) : productsScreen()),
      assess: () => assessSetupScreen(id),
      assessments: async () => (id ? assessmentScreen(id) : h('div', {}, h('h1', {}, 'Assessments & scan progress'), mobileScanNotice(), assessmentsTable(await api('GET', '/assessments')))),
      findings: () => (id ? findingScreen(id) : findingsScreen()),
      review: reviewScreen,
      remediation: remediationScreen,
      runners: runnersScreen,
      computer: computerScreen,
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
    if (navigated) window.scrollTo(0, 0);
  } catch (e) {
    root.replaceChildren(state.signedIn && state.me ? layout(errorBox(e)) : errorBox(e));
  }
}

/** Entry point used by every platform shell. */
export function startApp(platform: Platform) {
  P = platform;
  document.documentElement.dataset.platform = platform.kind;
  window.addEventListener('hashchange', render);
  render();
}
