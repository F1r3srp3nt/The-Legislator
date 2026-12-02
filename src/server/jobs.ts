/**
 * In-process job runner with bounded concurrency and cancellation.
 * Scans are bounded by the scope budget; cancellation aborts in-flight requests.
 */
import type { Service } from './service.ts';
import type { Config } from './config.ts';
import { collectInputs } from '../runner/run.ts';
import type { AssessmentScope } from '../core/schemas/assessment.ts';
import type { Webhooks } from './webhooks.ts';

interface Job {
  orgId: string;
  assessmentId: string;
  controller: AbortController;
}

export class JobRunner {
  readonly #queue: Job[] = [];
  readonly #running = new Map<string, Job>();
  readonly #svc: Service;
  readonly #cfg: Config;
  readonly #hooks: Webhooks;
  readonly #idle: Array<() => void> = [];

  constructor(svc: Service, cfg: Config, hooks: Webhooks) {
    this.#svc = svc;
    this.#cfg = cfg;
    this.#hooks = hooks;
  }

  enqueue(orgId: string, assessmentId: string): void {
    if (this.#running.has(assessmentId) || this.#queue.some((j) => j.assessmentId === assessmentId)) return;
    this.#svc.setAssessmentState(orgId, assessmentId, { status: 'queued', error: null, progress: { phase: 'queued' } });
    this.#queue.push({ orgId, assessmentId, controller: new AbortController() });
    this.#pump();
  }

  cancel(orgId: string, assessmentId: string): boolean {
    const q = this.#queue.findIndex((j) => j.assessmentId === assessmentId && j.orgId === orgId);
    if (q >= 0) {
      this.#queue.splice(q, 1);
      this.#svc.setAssessmentState(orgId, assessmentId, { status: 'cancelled', finished: true });
      return true;
    }
    const r = this.#running.get(assessmentId);
    if (r && r.orgId === orgId) {
      r.controller.abort();
      return true;
    }
    return false;
  }

  /** Resolves when no jobs are queued or running (used by tests and graceful shutdown). */
  idle(): Promise<void> {
    if (!this.#queue.length && !this.#running.size) return Promise.resolve();
    return new Promise((r) => this.#idle.push(r));
  }

  #pump() {
    while (this.#running.size < this.#cfg.maxConcurrentJobs && this.#queue.length) {
      const job = this.#queue.shift()!;
      this.#running.set(job.assessmentId, job);
      this.#run(job).finally(() => {
        this.#running.delete(job.assessmentId);
        this.#pump();
        if (!this.#queue.length && !this.#running.size) this.#idle.splice(0).forEach((r) => r());
      });
    }
  }

  async #run(job: Job) {
    const { orgId, assessmentId } = job;
    const svc = this.#svc;
    try {
      const a = svc.getAssessment(orgId, assessmentId);
      const product = svc.getProduct(orgId, a.productId);
      svc.setAssessmentState(orgId, assessmentId, { status: 'running', started: true, progress: { phase: 'starting' } });
      let last = 0;
      const { inputs, scan } = await collectInputs(a.scope as AssessmentScope, {
        allowPrivateTargets: this.#cfg.allowPrivateTargets,
        repoRoots: this.#cfg.repoRoots,
        signal: job.controller.signal,
        onProgress: (p) => {
          if (Date.now() - last < 250) return;
          last = Date.now();
          svc.setAssessmentState(orgId, assessmentId, { progress: p });
        },
      });
      const cancelled = job.controller.signal.aborted;
      svc.setAssessmentState(orgId, assessmentId, { progress: { phase: 'evaluate' } });
      svc.saveInputsAndEvaluate(orgId, assessmentId, inputs, scan, product.profile);
      const status = cancelled ? 'cancelled' : 'completed';
      svc.setAssessmentState(orgId, assessmentId, { status, finished: true, progress: { phase: 'done' } });
      const retest = status === 'completed' ? svc.reconcileRetest(orgId, assessmentId) : { fixed: [], regressed: [] };
      svc.audit(orgId, 'system', `assessment.${status}`, assessmentId, { fixed: retest.fixed.length, regressed: retest.regressed.length });
      const fresh = svc.getAssessment(orgId, assessmentId);
      await this.#hooks.emit(orgId, `assessment.${status}`, { assessmentId, productId: a.productId, build: fresh.build, coverage: fresh.coverage, verifiedFixed: retest.fixed, regressed: retest.regressed });
      if (retest.regressed.length) await this.#hooks.emit(orgId, 'finding.regressed', { assessmentId, findingIds: retest.regressed });
    } catch (e) {
      svc.setAssessmentState(orgId, assessmentId, { status: 'failed', finished: true, error: (e as Error).message.slice(0, 500) });
      svc.audit(orgId, 'system', 'assessment.failed', assessmentId, { error: (e as Error).message.slice(0, 500) });
      await this.#hooks.emit(orgId, 'assessment.failed', { assessmentId }).catch(() => undefined);
    }
  }
}
