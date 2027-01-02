import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

export interface Config {
  env: 'development' | 'production' | 'test';
  port: number;
  host: string;
  dataDir: string;
  dbPath: string;
  authMode: 'local-dev' | 'oidc';
  masterKey: Buffer;
  allowPrivateTargets: boolean;
  repoRoots: string[];
  rulePacksDir: string;
  evidenceRetentionDays: number;
  maxConcurrentJobs: number;
  /** Run scans inside the API process. Disable to require standalone/desktop runners. */
  embeddedRunner: boolean;
  /** Label recorded on assessments executed by the embedded runner. */
  runnerLabel: string;
  /** Exact origins allowed to call the API cross-origin (mobile WebViews, desktop dev). Empty = none. */
  corsOrigins: string[];
  /** Exact Host names (no port) accepted besides loopback names. Empty with real authentication = any Host. */
  allowedHosts: string[];
  /** Shared passcode for development sign-in. Mandatory as soon as local-dev is reachable by a non-loopback name. */
  devPasscode: string;
  /** HCG Identity is migrating; nothing is assumed. These stay empty until a verified contract exists. */
  oidc: { issuer: string; audience: string; jwksUri: string };
}

function bool(v: string | undefined): boolean {
  return v === '1' || v === 'true';
}

const ENVS = ['development', 'test', 'production'] as const;
const AUTH_MODES = ['local-dev', 'oidc'] as const;
/** Fails closed: a typo such as "prod" must stop startup, not silently select a permissive default. */
function oneOf<T extends string>(name: string, value: string, allowed: readonly T[]): T {
  if (!(allowed as readonly string[]).includes(value)) throw new Error(`${name} must be one of ${allowed.join(', ')} (got "${value}")`);
  return value as T;
}
function int(name: string, value: string | undefined, fallback: number, min: number, max: number): number {
  const n = value === undefined || value === '' ? fallback : Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be a whole number between ${min} and ${max} (got "${value}")`);
  return n;
}
const LOOPBACK_BIND = new Set(['127.0.0.1', '::1', 'localhost']);
/** Names that only ever reach this machine. 10.0.2.2 is the Android emulator's alias for its host's loopback. */
export const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '[::1]', 'localhost', '10.0.2.2']);

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<Config> = {}): Config {
  const mode = oneOf('LEGISLATOR_ENV', env.LEGISLATOR_ENV || 'development', ENVS);
  const dataDir = resolve(env.LEGISLATOR_DATA_DIR ?? 'data');
  const authMode = oneOf('LEGISLATOR_AUTH_MODE', env.LEGISLATOR_AUTH_MODE || 'local-dev', AUTH_MODES);
  const host = env.LEGISLATOR_HOST || '127.0.0.1';
  const allowedHosts = (env.LEGISLATOR_ALLOWED_HOSTS ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
  const devPasscode = env.LEGISLATOR_DEV_PASSCODE ?? '';
  if (authMode === 'local-dev' && mode === 'production') throw new Error('LEGISLATOR_AUTH_MODE=local-dev is refused when LEGISLATOR_ENV=production');
  if (authMode === 'oidc') {
    // Intentionally not implemented against an unconfirmed issuer. See docs/integrations/HCG.md.
    throw new Error('LEGISLATOR_AUTH_MODE=oidc is planned: HCG Identity contract not yet verified. Use local-dev for development.');
  }
  if (authMode === 'local-dev') {
    // Development sign-in has no real identity check, so it must not be reachable by other machines.
    if (!LOOPBACK_BIND.has(host)) throw new Error(`LEGISLATOR_AUTH_MODE=local-dev only listens on loopback (LEGISLATOR_HOST=${host} refused). To test from another device, put a TLS proxy in front and set LEGISLATOR_ALLOWED_HOSTS and LEGISLATOR_DEV_PASSCODE.`);
    if (allowedHosts.some((h) => !LOOPBACK_HOSTS.has(h)) && devPasscode.length < 12) throw new Error('LEGISLATOR_ALLOWED_HOSTS with local-dev authentication requires LEGISLATOR_DEV_PASSCODE (12 characters or more)');
  }
  let masterKey: Buffer;
  if (env.LEGISLATOR_MASTER_KEY) {
    masterKey = Buffer.from(env.LEGISLATOR_MASTER_KEY, 'base64');
  } else {
    if (mode === 'production') throw new Error('LEGISLATOR_MASTER_KEY (base64, 32 bytes) is required in production');
    mkdirSync(dataDir, { recursive: true });
    const keyFile = join(dataDir, 'dev-master.key');
    if (!existsSync(keyFile)) {
      writeFileSync(keyFile, randomBytes(32).toString('base64'), { mode: 0o600 });
    }
    chmodSync(keyFile, 0o600);
    masterKey = Buffer.from(readFileSync(keyFile, 'utf8').trim(), 'base64');
  }
  if (masterKey.length !== 32) throw new Error('LEGISLATOR_MASTER_KEY must decode to 32 bytes');
  const allowPrivate = bool(env.LEGISLATOR_ALLOW_PRIVATE_TARGETS);
  if (allowPrivate && mode === 'production') throw new Error('LEGISLATOR_ALLOW_PRIVATE_TARGETS is refused in production');
  return {
    env: mode,
    port: int('LEGISLATOR_PORT', env.LEGISLATOR_PORT, 8787, 0, 65535),
    host,
    allowedHosts,
    devPasscode,
    dataDir,
    dbPath: env.LEGISLATOR_DB ?? join(dataDir, 'legislator.sqlite'),
    authMode,
    masterKey,
    allowPrivateTargets: allowPrivate,
    embeddedRunner: env.LEGISLATOR_EMBEDDED_RUNNER !== '0',
    runnerLabel: (env.LEGISLATOR_RUNNER_LABEL ?? 'server').slice(0, 80),
    corsOrigins: (env.LEGISLATOR_CORS_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean),
    repoRoots: (env.LEGISLATOR_REPO_ROOTS ?? '').split(delimiter).filter(Boolean).map((p) => resolve(p)),
    rulePacksDir: resolve(env.LEGISLATOR_RULEPACKS ?? resolve(import.meta.dirname, '../../rulepacks')),
    evidenceRetentionDays: int('LEGISLATOR_EVIDENCE_RETENTION_DAYS', env.LEGISLATOR_EVIDENCE_RETENTION_DAYS, 90, 1, 3650),
    maxConcurrentJobs: int('LEGISLATOR_MAX_JOBS', env.LEGISLATOR_MAX_JOBS, 2, 1, 32),
    oidc: { issuer: env.HCG_IDENTITY_ISSUER ?? '', audience: env.HCG_IDENTITY_AUDIENCE ?? '', jwksUri: env.HCG_IDENTITY_JWKS_URI ?? '' },
    ...overrides,
  };
}
