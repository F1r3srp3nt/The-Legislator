/**
 * Web dashboard shell. Served by the Legislator server itself (same origin). The session token is
 * kept in sessionStorage: browsers offer no platform keystore to web pages, so the token is scoped
 * to the tab and discarded when it closes. Native apps use platform-protected storage instead.
 */
import { startApp } from '../client/ui.ts';
import type { Platform } from '../client/platform.ts';
import { httpRequest } from '../client/adapters/http.ts';

const auth = () => {
  const h: Record<string, string> = {};
  const t = sessionStorage.getItem('lgt');
  const o = sessionStorage.getItem('org');
  if (t) h.authorization = `Bearer ${t}`;
  if (o) h['x-legislator-org'] = o;
  return h;
};

const web: Platform = {
  kind: 'web',
  label: 'Web dashboard',
  credentialStore: 'browser session storage (cleared when the tab closes)',
  needsServerUrl: false,
  canRunScans: false,
  serverUrl: async () => location.origin,
  setServerUrl: async () => undefined,
  request: (m, p, b) => httpRequest('', m, p, b, auth()),
  requestPublic: (m, p, b) => httpRequest('', m, p, b, {}),
  async signInDevelopment(email, passcode) {
    const r = await httpRequest('', 'POST', '/api/v1/dev/login', { email, passcode }, {});
    if (r.status !== 200) throw new Error(r.data?.error?.message ?? `HTTP ${r.status}`);
    sessionStorage.setItem('lgt', r.data.token);
  },
  signedIn: async () => !!sessionStorage.getItem('lgt'),
  signOut: async () => sessionStorage.clear(),
  setOrganization: async (org) => sessionStorage.setItem('org', org),
  organization: async () => sessionStorage.getItem('org') ?? '',
  async exportReport(filename, mime, content) {
    const a = document.createElement('a');
    a.download = filename;
    a.href = URL.createObjectURL(new Blob([content], { type: mime }));
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    return 'downloaded';
  },
};

startApp(web);
