import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { join, resolve } from 'node:path';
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
  /** HCG Identity is migrating; nothing is assumed. These stay empty until a verified contract exists. */
  oidc: { issuer: string; audience: string; jwksUri: string };
}

function bool(v: string | undefined): boolean {
  return v === '1' || v === 'true';
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<Config> = {}): Config {
  const mode = (env.LEGISLATOR_ENV ?? 'development') as Config['env'];
  const dataDir = resolve(env.LEGISLATOR_DATA_DIR ?? 'data');
  const authMode = (env.LEGISLATOR_AUTH_MODE ?? 'local-dev') as Config['authMode'];
  if (authMode === 'local-dev' && mode === 'production') throw new Error('LEGISLATOR_AUTH_MODE=local-dev is refused when LEGISLATOR_ENV=production');
  if (authMode === 'oidc') {
    // Intentionally not implemented against an unconfirmed issuer. See docs/integrations/HCG.md.
    throw new Error('LEGISLATOR_AUTH_MODE=oidc is planned: HCG Identity contract not yet verified. Use local-dev for development.');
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
    port: Number(env.LEGISLATOR_PORT ?? 8787),
    host: env.LEGISLATOR_HOST ?? '127.0.0.1',
    dataDir,
    dbPath: env.LEGISLATOR_DB ?? join(dataDir, 'legislator.sqlite'),
    authMode,
    masterKey,
    allowPrivateTargets: allowPrivate,
    embeddedRunner: env.LEGISLATOR_EMBEDDED_RUNNER !== '0',
    runnerLabel: (env.LEGISLATOR_RUNNER_LABEL ?? 'server').slice(0, 80),
    corsOrigins: (env.LEGISLATOR_CORS_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean),
    repoRoots: (env.LEGISLATOR_REPO_ROOTS ?? '').split(':').filter(Boolean).map((p) => resolve(p)),
    rulePacksDir: resolve(env.LEGISLATOR_RULEPACKS ?? resolve(import.meta.dirname, '../../rulepacks')),
    evidenceRetentionDays: Number(env.LEGISLATOR_EVIDENCE_RETENTION_DAYS ?? 365),
    maxConcurrentJobs: Number(env.LEGISLATOR_MAX_JOBS ?? 2),
    oidc: { issuer: env.HCG_IDENTITY_ISSUER ?? '', audience: env.HCG_IDENTITY_AUDIENCE ?? '', jwksUri: env.HCG_IDENTITY_JWKS_URI ?? '' },
    ...overrides,
  };
}
