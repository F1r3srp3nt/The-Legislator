/** Desktop renderer: the shared UI with the Electron platform adapter (IPC to the main process). */
import { startApp } from '../client/ui.ts';
import type { Platform, ApiResponse, LocalRunnerStatus } from '../client/platform.ts';

interface Bridge {
  request(m: string, p: string, b?: unknown): Promise<ApiResponse>;
  requestPublic(m: string, p: string, b?: unknown): Promise<ApiResponse>;
  serverUrl(): Promise<string>;
  setServerUrl(u: string): Promise<void>;
  signInDevelopment(email: string, passcode?: string): Promise<void>;
  signedIn(): Promise<boolean>;
  signOut(): Promise<void>;
  setOrganization(o: string): Promise<void>;
  organization(): Promise<string>;
  saveReport(f: string, m: string, c: string): Promise<'saved' | 'cancelled'>;
  pickRepository(): Promise<string | null>;
  removeRoot(d: string): Promise<void>;
  runnerStatus(): Promise<LocalRunnerStatus>;
  enableRunner(): Promise<LocalRunnerStatus>;
  disableRunner(): Promise<LocalRunnerStatus>;
  cancelCurrentJob(): Promise<void>;
  info(): Promise<{ platformName: string; credentialStore: string }>;
}
const B = (window as unknown as { legislatorDesktop: Bridge }).legislatorDesktop;

/** Electron prefixes IPC errors with "Error invoking remote method '…': Error: "; show only the message. */
const clean = async <T>(p: Promise<T>): Promise<T> => {
  try {
    return await p;
  } catch (e) {
    throw new Error(String((e as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
  }
};

async function main() {
const info = await B.info();
const desktop: Platform = {
  kind: 'desktop',
  label: `Desktop app · ${info.platformName}`,
  credentialStore: info.credentialStore,
  needsServerUrl: true,
  canRunScans: true,
  serverUrl: () => B.serverUrl(),
  setServerUrl: (u) => clean(B.setServerUrl(u)),
  request: (m, p, b) => clean(B.request(m, p, b)),
  requestPublic: (m, p, b) => clean(B.requestPublic(m, p, b)),
  signInDevelopment: (e, p) => clean(B.signInDevelopment(e, p)),
  signedIn: () => B.signedIn(),
  signOut: () => B.signOut(),
  setOrganization: (o) => clean(B.setOrganization(o)),
  organization: () => B.organization(),
  exportReport: (f, m, c) => clean(B.saveReport(f, m, c)),
  desktop: {
    platformName: info.platformName,
    pickRepository: () => clean(B.pickRepository()),
    removeRoot: (d) => clean(B.removeRoot(d)),
    runnerStatus: () => clean(B.runnerStatus()),
    enableRunner: () => clean(B.enableRunner()),
    disableRunner: () => clean(B.disableRunner()),
    cancelCurrentJob: () => clean(B.cancelCurrentJob()),
  },
};
startApp(desktop);
}
void main();
