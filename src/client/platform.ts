/**
 * Platform adapter contract. One UI (src/client/ui.ts) runs in the browser dashboard, the
 * Electron desktop app (macOS, Windows) and the Capacitor mobile app (iOS, Android). Adapters
 * differ only in transport, credential storage and native capabilities; all compliance logic
 * stays on the server and in runners, behind the same versioned API.
 */
export type PlatformKind = 'web' | 'desktop' | 'ios' | 'android';

export interface ApiResponse {
  status: number;
  /** Parsed JSON, or text for non-JSON responses (e.g. the HTML report). */
  data: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export interface LocalRunnerStatus {
  /** Server-side runner registration (null until this computer is registered as a runner). */
  runnerId: string | null;
  runnerName: string | null;
  running: boolean;
  currentJob: { jobId: string; phase: string; detail?: string } | null;
  lastResult: { jobId: string; status: string; error?: string } | null;
  allowedRoots: string[];
  /** Where the runner token is stored, e.g. "macOS Keychain (Electron safeStorage)". */
  credentialStore: string;
  error: string | null;
}

export interface DesktopCapabilities {
  /** Opens a native folder picker; the chosen folder becomes an allowed repository root. */
  pickRepository(): Promise<string | null>;
  removeRoot(path: string): Promise<void>;
  runnerStatus(): Promise<LocalRunnerStatus>;
  /** Registers this computer as a desktop runner (once) and starts polling for its jobs. */
  enableRunner(): Promise<LocalRunnerStatus>;
  disableRunner(): Promise<LocalRunnerStatus>;
  cancelCurrentJob(): Promise<void>;
  platformName: string;
}

export interface Platform {
  kind: PlatformKind;
  /** Human-readable platform description shown in the UI. */
  label: string;
  /** Where the session credential is kept, shown to the user. */
  credentialStore: string;
  /** Native clients talk to a configured server; the web dashboard uses its own origin. */
  needsServerUrl: boolean;
  /** Mobile clients do not run scans; they request them from runners. */
  canRunScans: boolean;
  serverUrl(): Promise<string>;
  setServerUrl(url: string): Promise<void>;
  /** Authenticated API call (the adapter attaches the credential and organization header). */
  request(method: string, path: string, body?: unknown): Promise<ApiResponse>;
  /** Unauthenticated API call (meta, development user list). */
  requestPublic(method: string, path: string, body?: unknown): Promise<ApiResponse>;
  /** Local development sign-in (refused by servers in production). */
  signInDevelopment(email: string, passcode?: string): Promise<void>;
  signedIn(): Promise<boolean>;
  signOut(): Promise<void>;
  setOrganization(orgId: string): Promise<void>;
  organization(): Promise<string>;
  /** Save (desktop/web) or share (mobile) an exported report. */
  exportReport(filename: string, mime: string, content: string): Promise<'saved' | 'shared' | 'downloaded' | 'cancelled'>;
  desktop?: DesktopCapabilities;
}

/** Validates a server URL: https, or http only for loopback/emulator development hosts. */
export function normalizeServerUrl(raw: string): string {
  const u = new URL(raw.trim());
  const devHosts = ['127.0.0.1', 'localhost', '10.0.2.2', '[::1]'];
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && devHosts.includes(u.hostname))) {
    throw new Error('Server URL must use https (http is accepted only for local development hosts)');
  }
  if (u.username || u.password) throw new Error('Credentials in URLs are not allowed');
  return u.origin;
}

/** API paths accepted from the UI: relative /api/v1 paths only (no scheme, host or traversal). */
export function assertApiPath(path: string): void {
  if (!/^\/[A-Za-z0-9/_\-.~%?=&:]*$/.test(path) || path.includes('..') || path.startsWith('//')) throw new Error(`invalid API path: ${path.slice(0, 80)}`);
}
