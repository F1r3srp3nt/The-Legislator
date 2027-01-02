/**
 * Remote runner client: claims jobs from a Legislator server, collects inspection inputs locally
 * with the shared core (website crawler, repository inspector, storage probe) and submits them
 * for evaluation. Used by the standalone CLI runner and by the desktop app's local runner.
 *
 * The runner enforces its own policy (allowed repository roots, private-network targets) in
 * addition to the server's checks: a server cannot make a runner read outside its allowed roots.
 */
import os from 'node:os';
import { collectInputs } from './run.ts';
import { redactValue } from '../core/redact.ts';
import { RunnerJob, RUNNER_RESULT_SCHEMA_VERSION, type RunnerResult } from '../core/schemas/runner.ts';
import { APP_VERSION } from '../core/util.ts';

export interface RemoteRunnerOptions {
  serverUrl: string;
  /** Runner token (lgr_…). Supplied from protected storage or an environment variable, never argv. */
  token: string;
  /** Directories this runner may inspect as repositories. Empty = repository inspection refused. */
  allowedRoots: string[];
  allowPrivateTargets: boolean;
  label?: string;
  /** Reported runner kind; the server records the kind from the registration. */
  kind?: 'standalone' | 'desktop';
  log?: (msg: string) => void;
  fetchImpl?: typeof fetch;
}

export interface JobOutcome {
  jobId: string;
  status: 'completed' | 'cancelled' | 'failed';
  error?: string;
  serverStatus?: string;
}

export class RemoteRunner {
  readonly #o: RemoteRunnerOptions;
  readonly #fetch: typeof fetch;
  #current: AbortController | null = null;

  constructor(opts: RemoteRunnerOptions) {
    const u = new URL(opts.serverUrl);
    if (u.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) {
      throw new Error('Runner server URL must use https (plain http is allowed only for localhost development)');
    }
    this.#o = { ...opts, serverUrl: u.origin };
    this.#fetch = opts.fetchImpl ?? fetch;
  }

  info() {
    return { platform: process.platform, arch: process.arch, version: APP_VERSION, label: this.#o.label ?? os.hostname().slice(0, 60) };
  }

  async #call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const r = await this.#fetch(`${this.#o.serverUrl}/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${this.#o.token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    const data = text ? JSON.parse(text) : {};
    if (!r.ok) throw new Error(`${method} ${path}: HTTP ${r.status} ${data?.error?.message ?? ''}`.trim());
    return data as T;
  }

  heartbeat() {
    const i = this.info();
    return this.#call<{ id: string; name: string }>('POST', '/runner/heartbeat', { platform: i.platform, arch: i.arch, version: i.version });
  }

  /** Cancels the job currently executing locally (e.g. the desktop user pressed Stop). */
  cancelCurrent() {
    this.#current?.abort();
  }

  /** Claims and executes at most one job. Returns null when no job is waiting. */
  async runOnce(onProgress?: (p: { jobId: string; phase: string; detail?: string }) => void): Promise<JobOutcome | null> {
    const { job: raw } = await this.#call<{ job: unknown }>('POST', '/runner/claim', {});
    if (!raw) return null;
    const job = RunnerJob.parse(raw);
    const log = this.#o.log ?? (() => undefined);
    log(`claimed ${job.jobId} (${job.environment})`);
    const ac = new AbortController();
    this.#current = ac;
    let last = 0;
    const report = async (p: { phase: string; detail?: string; pagesFetched?: number }) => {
      onProgress?.({ jobId: job.jobId, ...p });
      if (Date.now() - last < 1000) return;
      last = Date.now();
      try {
        const r = await this.#call<{ cancelRequested: boolean }>('POST', `/runner/jobs/${job.jobId}/progress`, { progress: p });
        if (r.cancelRequested) ac.abort();
      } catch (e) {
        log(`progress update failed: ${(e as Error).message}`);
      }
    };
    const i = this.info();
    const runnerMeta = { name: i.label, kind: this.#o.kind ?? 'standalone', platform: i.platform, arch: i.arch, version: i.version, label: i.label };
    try {
      // The runner's own policy applies regardless of what the job requests.
      if (job.scope.allowPrivateNetwork && !this.#o.allowPrivateTargets) throw new Error('This runner does not permit private-network targets');
      if (job.scope.repository && !this.#o.allowedRoots.length) throw new Error('This runner has no allowed repository roots');
      const { inputs, scan } = await collectInputs(job.scope, {
        allowPrivateTargets: this.#o.allowPrivateTargets,
        repoRoots: this.#o.allowedRoots,
        signal: ac.signal,
        onProgress: (p) => void report(p),
      });
      // Redact before anything leaves this machine; the server redacts again.
      const result: RunnerResult = {
        schemaVersion: RUNNER_RESULT_SCHEMA_VERSION,
        jobId: job.jobId,
        status: ac.signal.aborted ? 'cancelled' : 'completed',
        runner: runnerMeta,
        inputs: redactValue(inputs).value as unknown as Record<string, unknown>,
        scan: redactValue(scan).value as unknown as Record<string, unknown>,
      };
      const res = await this.#call<{ status: string }>('POST', `/runner/jobs/${job.jobId}/result`, result);
      log(`submitted ${job.jobId}: ${res.status}`);
      return { jobId: job.jobId, status: result.status, serverStatus: res.status };
    } catch (e) {
      const error = redactValue((e as Error).message).value.slice(0, 500);
      await this.#call('POST', `/runner/jobs/${job.jobId}/result`, { schemaVersion: RUNNER_RESULT_SCHEMA_VERSION, jobId: job.jobId, status: 'failed', error, runner: runnerMeta, inputs: {}, scan: {} }).catch(() => undefined);
      log(`job ${job.jobId} failed: ${error}`);
      return { jobId: job.jobId, status: 'failed', error };
    } finally {
      this.#current = null;
    }
  }

  /** Polls for jobs until the signal aborts. Heavy or continuous work belongs here, not on phones. */
  async loop(signal: AbortSignal, intervalMs = 5000, onProgress?: Parameters<RemoteRunner['runOnce']>[0], onOutcome?: (o: JobOutcome) => void, onError?: (message: string | null) => void): Promise<void> {
    const log = this.#o.log ?? (() => undefined);
    let lastBeat = 0;
    while (!signal.aborted) {
      try {
        if (Date.now() - lastBeat > 30_000) {
          await this.heartbeat();
          lastBeat = Date.now();
        }
        const out = await this.runOnce(onProgress);
        onError?.(null);
        if (out) {
          onOutcome?.(out);
          continue;
        }
      } catch (e) {
        log(`runner error: ${(e as Error).message}`);
        onError?.((e as Error).message);
      }
      await new Promise((r) => {
        const t = setTimeout(r, intervalMs);
        signal.addEventListener('abort', () => (clearTimeout(t), r(undefined)), { once: true });
      });
    }
  }
}
