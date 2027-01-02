/**
 * Mobile shell (iOS, Android) built with Capacitor. The shared UI runs in the system WebView;
 * this adapter supplies:
 * - native HTTP (CapacitorHttp) so requests are not subject to WebView mixed-content rules,
 * - platform-protected credential storage (iOS Keychain, Android Keystore-backed storage),
 * - report sharing through the native share sheet.
 * Phones never run scans: they request them from server or desktop runners and monitor progress.
 */
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { Share } from '@capacitor/share';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { SecureStoragePlugin } from 'capacitor-secure-storage-plugin';
import { startApp } from '../client/ui.ts';
import { assertApiPath, normalizeServerUrl, type ApiResponse, type Platform } from '../client/platform.ts';

const KEY = { server: 'legislator.server', token: 'legislator.session', org: 'legislator.org' };
const secureGet = async (key: string) => {
  try {
    return (await SecureStoragePlugin.get({ key })).value;
  } catch {
    return '';
  }
};
const secureSet = (key: string, value: string) => (value ? SecureStoragePlugin.set({ key, value }) : SecureStoragePlugin.remove({ key }).catch(() => undefined));

const cache = { server: '', token: '', org: '' };
async function load() {
  cache.server = await secureGet(KEY.server);
  cache.token = await secureGet(KEY.token);
  cache.org = await secureGet(KEY.org);
}

async function request(method: string, path: string, body: unknown, authenticated: boolean): Promise<ApiResponse> {
  assertApiPath(path);
  if (!path.startsWith('/api/v1/')) throw new Error('only /api/v1 paths are allowed');
  if (!cache.server) throw new Error('No server configured');
  const headers: Record<string, string> = { accept: 'application/json' };
  if (authenticated && cache.token) headers.authorization = `Bearer ${cache.token}`;
  if (authenticated && cache.org) headers['x-legislator-org'] = cache.org;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await CapacitorHttp.request({ url: `${cache.server}${path}`, method, headers, data: body, disableRedirects: true, connectTimeout: 15000, readTimeout: 60000 });
  let data = r.data;
  if (typeof data === 'string' && /json/.test(String(r.headers['content-type'] ?? r.headers['Content-Type'] ?? '')) && data) {
    try {
      data = JSON.parse(data);
    } catch {
      /* keep text */
    }
  }
  return { status: r.status, data };
}

const platform = Capacitor.getPlatform();
const kind = platform === 'ios' ? 'ios' : 'android';
const native = Capacitor.isNativePlatform();
const mobile: Platform = {
  kind,
  label: !native ? 'Mobile build in a browser (preview only — not a native app)' : kind === 'ios' ? 'iOS app' : 'Android app',
  credentialStore: !native ? 'browser storage (preview only; not protected)' : kind === 'ios' ? 'iOS Keychain' : 'Android Keystore-encrypted storage',
  needsServerUrl: true,
  canRunScans: false,
  serverUrl: async () => cache.server,
  async setServerUrl(url) {
    const next = normalizeServerUrl(url);
    if (next !== cache.server) {
      cache.token = '';
      cache.org = '';
      await secureSet(KEY.token, '');
      await secureSet(KEY.org, '');
    }
    cache.server = next;
    await secureSet(KEY.server, next);
  },
  request: (m, p, b) => request(m, p, b, true),
  requestPublic: (m, p, b) => request(m, p, b, false),
  async signInDevelopment(email, passcode) {
    const r = await request('POST', '/api/v1/dev/login', { email, passcode }, false);
    if (r.status !== 200) throw new Error(r.data?.error?.message ?? `HTTP ${r.status}`);
    cache.token = String(r.data.token);
    await secureSet(KEY.token, cache.token);
  },
  signedIn: async () => !!cache.token,
  async signOut() {
    cache.token = '';
    cache.org = '';
    await secureSet(KEY.token, '');
    await secureSet(KEY.org, '');
  },
  async setOrganization(org) {
    cache.org = org;
    await secureSet(KEY.org, org);
  },
  organization: async () => cache.org,
  async exportReport(filename, _mime, content) {
    const safe = filename.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120);
    const file = await Filesystem.writeFile({ path: safe, data: content, directory: Directory.Cache, encoding: Encoding.UTF8 });
    try {
      await Share.share({ title: safe, url: file.uri, dialogTitle: 'Share report' });
      return 'shared';
    } catch (e) {
      if (/cancel/i.test((e as Error).message)) return 'cancelled';
      throw e;
    }
  },
};

void load().then(() => startApp(mobile));
