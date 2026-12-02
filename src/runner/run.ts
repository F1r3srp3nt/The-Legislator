/**
 * Shared assessment runner used by both the CLI and the server job queue:
 * scope → inspectors/connectors → normalized inputs → deterministic evaluation.
 */
import type { AssessmentScope, ScanSummary } from '../core/schemas/assessment.ts';
import type { InspectionInputs, ManualResult } from '../core/inputs.ts';
import { scanWebsite } from '../scanner/website.ts';
import { inspectRepository } from '../scanner/repository.ts';
import { probeStorage } from '../connectors/storage-s3-anonymous.ts';
import { evaluate, type EvaluationResult } from '../core/evaluate.ts';
import type { LoadedRule } from '../core/rules/registry.ts';
import type { ProductProfile } from '../core/schemas/profile.ts';

export interface RunEnvironment {
  /** Deployment-level switch; scopes may only use private targets when this is true. */
  allowPrivateTargets: boolean;
  /** Server mode: repositories must live under one of these roots. Undefined = CLI (any local path). */
  repoRoots?: string[];
  signal?: AbortSignal;
  onProgress?: (p: { phase: string; detail?: string; pagesFetched?: number }) => void;
}

export interface CollectResult {
  inputs: InspectionInputs;
  scan: ScanSummary;
}

export async function collectInputs(scope: AssessmentScope, env: RunEnvironment, manual: ManualResult[] = []): Promise<CollectResult> {
  const inputs: InspectionInputs = { manual };
  const scan: ScanSummary = { untrustedContentWarnings: [] };
  const privateOk = scope.allowPrivateNetwork && env.allowPrivateTargets;
  const scopeNotes: string[] = [];
  if (scope.allowPrivateNetwork && !env.allowPrivateTargets) scopeNotes.push('Scope requested private-network targets but this deployment does not permit them; such requests are blocked.');

  if (scope.website) {
    env.onProgress?.({ phase: 'website', detail: scope.website.startUrls.join(', ') });
    const ws = await scanWebsite({
      startUrls: scope.website.startUrls,
      allowedHosts: scope.website.allowedHosts,
      allowPrivateNetwork: privateOk,
      respectRobots: scope.website.respectRobots,
      exposureProbes: scope.website.exposureProbes,
      budget: scope.budget,
      signal: env.signal,
      onProgress: (p) => env.onProgress?.({ phase: `website:${p.phase}`, detail: p.url, pagesFetched: p.pagesFetched }),
    });
    inputs.website = ws;
    scan.website = { completeness: ws.completeness, pagesFetched: ws.pages.length, bytesFetched: ws.bytesFetched, errors: [...scopeNotes, ...ws.errors].slice(0, 100), blocked: ws.blocked.slice(0, 100) };
    for (const p of ws.pages) for (const s of p.injectionSignals) scan.untrustedContentWarnings.push(`${p.url}: instruction-like text ignored: "${s}"`);
  }
  if (scope.repository && !env.signal?.aborted) {
    env.onProgress?.({ phase: 'repository' });
    const repo = inspectRepository({ path: scope.repository.path, budget: scope.budget, signal: env.signal, allowedRoots: env.repoRoots });
    inputs.repository = repo;
    scan.repository = { completeness: repo.completeness, filesInspected: repo.filesInspected, commit: repo.commit, errors: repo.errors.slice(0, 100) };
    for (const s of repo.injectionSignals) scan.untrustedContentWarnings.push(`${s.file}: instruction-like text ignored: "${s.excerpt}"`);
  }
  if (scope.storage.length && !env.signal?.aborted) {
    inputs.storage = [];
    scan.storage = [];
    for (const t of scope.storage) {
      env.onProgress?.({ phase: 'storage', detail: t.name });
      const p = await probeStorage(t, { allowPrivateNetwork: privateOk, timeoutMs: scope.budget.requestTimeoutMs, signal: env.signal });
      inputs.storage.push(p);
      scan.storage.push({ name: t.name, status: p.status === 'ok' ? `listing ${p.listing}` : `error: ${p.error}` });
    }
  }
  scan.untrustedContentWarnings = scan.untrustedContentWarnings.slice(0, 50);
  return { inputs, scan };
}

export interface RunAssessmentInput {
  assessmentId: string;
  productName: string;
  profile: ProductProfile;
  scope: AssessmentScope;
  rules: LoadedRule[];
  manual?: ManualResult[];
  secrets?: string[];
}

export async function runAssessment(input: RunAssessmentInput, env: RunEnvironment): Promise<{ evaluation: EvaluationResult; scan: ScanSummary; inputs: InspectionInputs }> {
  const { inputs, scan } = await collectInputs(input.scope, env, input.manual ?? []);
  env.onProgress?.({ phase: 'evaluate' });
  const build = { ...input.scope.build };
  if (!build.commit && inputs.repository?.commit) build.commit = inputs.repository.commit;
  const evaluation = evaluate({
    assessmentId: input.assessmentId,
    productName: input.productName,
    environment: input.scope.environment,
    build,
    profile: input.profile,
    rules: input.rules,
    inputs,
    evaluatedAt: new Date().toISOString(),
    secrets: input.secrets,
  });
  return { evaluation, scan, inputs };
}
