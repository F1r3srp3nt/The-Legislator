import type { CheckDefinition, CheckOutcome, EvidenceDraft } from './types.ts';
import { notTested } from './types.ts';
import type { StorageProbe } from '../inputs.ts';

function matchesExpected(contentType: string, expected: string[]): boolean {
  if (!expected.length) return false;
  return expected.some((e) => (e.endsWith('/*') ? contentType.startsWith(e.slice(0, -1)) : contentType === e));
}

function outcomeFor(p: StorageProbe): CheckOutcome {
  const evidence: EvidenceDraft[] = [{
    kind: 'storage_probe',
    collectedAt: p.probedAt,
    source: p.endpoint,
    summary: `Anonymous probe of "${p.name}": listing ${p.listing} (HTTP ${p.listingHttpStatus}); ${p.objectsSampled.length} object(s) sampled; ${p.protectedKeyResults.length} protected key(s) tested`,
    data: {
      intendedVisibility: p.intendedVisibility,
      listing: p.listing,
      listingHttpStatus: p.listingHttpStatus,
      sample: p.objectsSampled.slice(0, 50),
      truncated: p.truncated,
      protectedKeys: p.protectedKeyResults,
      error: p.error ?? null,
    },
  }];
  const base: CheckOutcome = {
    result: 'inconclusive',
    summary: '',
    observed: '',
    expected: '',
    confidence: 'high',
    severity: 'medium',
    component: `storage:${p.name}`,
    key: p.name,
    limitations: [
      'Anonymous (unauthenticated) probe only: bucket policies, ACLs and signed-URL practices were not read.',
      'Object contents were not downloaded; classification uses object keys and metadata only.',
    ],
    evidence,
    method: 'connector',
  };
  if (p.status === 'error' || p.listing === 'error') {
    return { ...base, result: 'inconclusive', confidence: 'low', summary: `Probe of "${p.name}" failed: ${p.error ?? 'unexpected response'}.`, observed: p.error ?? `HTTP ${p.listingHttpStatus}`, expected: 'Storage access matches intended visibility.' };
  }
  const exposedProtected = p.protectedKeyResults.filter((k) => k.accessible);
  const sensitive = p.objectsSampled.filter((o) => o.sensitiveReason);
  const unexpected = p.objectsSampled.filter((o) => !matchesExpected(o.contentType, p.expectedPublicContent));
  const facts = `listing ${p.listing}; ${exposedProtected.length}/${p.protectedKeyResults.length} protected key(s) readable; ${sensitive.length} sensitive-looking object name(s)`;

  if (exposedProtected.length) {
    return { ...base, result: 'failed', severity: 'critical', summary: `Protected object(s) readable anonymously in "${p.name}": ${exposedProtected.map((k) => k.key).join(', ')}.`, observed: facts, expected: 'Objects designated as protected are not readable without authorization.' };
  }
  if (p.intendedVisibility === 'private') {
    if (p.listing === 'public') {
      return { ...base, result: 'failed', severity: sensitive.length ? 'critical' : 'high', summary: `Bucket "${p.name}" is intended to be private but is anonymously listable.`, observed: facts, expected: 'Private storage denies anonymous listing and reads.' };
    }
    if (p.listing === 'not_found') {
      return { ...base, result: 'inconclusive', confidence: 'medium', summary: `Bucket "${p.name}" was not found at the configured endpoint.`, observed: facts, expected: 'Configured endpoint identifies the bucket.' };
    }
    return { ...base, result: 'passed', severity: 'info', summary: `Bucket "${p.name}" denies anonymous listing${p.protectedKeyResults.length ? ' and protected keys are not readable' : ''}.`, observed: facts, expected: 'Private storage denies anonymous access.', limitations: [...base.limitations, p.protectedKeyResults.length ? '' : 'No protected keys were supplied, so anonymous object reads with guessed keys were not tested.'].filter(Boolean) };
  }
  if (p.intendedVisibility === 'public') {
    if (sensitive.length) {
      return { ...base, result: 'failed', confidence: 'medium', severity: 'high', summary: `Public bucket "${p.name}" contains object(s) whose names suggest sensitive content: ${sensitive.slice(0, 5).map((o) => o.key).join(', ')}.`, observed: facts, expected: 'Deliberately public storage contains only content intended for publication.' };
    }
    if (p.expectedPublicContent.length && unexpected.length) {
      return { ...base, result: 'inconclusive', confidence: 'medium', severity: 'medium', summary: `Public bucket "${p.name}" contains ${unexpected.length} object(s) outside the declared public content types.`, observed: `${facts}; unexpected types: ${[...new Set(unexpected.map((o) => o.contentType || 'unknown'))].join(', ')}`, expected: 'Public content matches declared intended content.' };
    }
    return { ...base, result: 'passed', severity: 'info', summary: `Bucket "${p.name}" is deliberately public and sampled contents match the declared public content.`, observed: facts, expected: 'Deliberately public storage contains only content intended for publication.', limitations: [...base.limitations, p.listing === 'public' ? 'Anonymous listing is enabled; consider disabling listing even for public assets.' : ''].filter(Boolean) };
  }
  // intended visibility unknown
  return { ...base, result: 'inconclusive', confidence: 'medium', severity: p.listing === 'public' ? 'medium' : 'low', summary: `Intended visibility of "${p.name}" is unknown; anonymous listing is ${p.listing}.`, observed: facts, expected: 'Intended visibility declared so exposure can be evaluated.' };
}

export const storageAnonymousAccess: CheckDefinition = {
  id: 'storage.anonymous-access',
  family: 'F06-storage-exposure',
  title: 'Object storage anonymous access matches intended visibility',
  mode: 'backend',
  kind: 'connector',
  conclusionCeiling: 'suspected_violation',
  description: 'S3-compatible anonymous probe: tests anonymous listing and reads of owner-designated protected keys, and compares with the declared intended visibility and content.',
  limitations: ['A deliberately public bucket containing public assets is not a violation; evaluation depends on declared intent and contents.'],
  run({ inputs }) {
    const probes = inputs.storage ?? [];
    if (!probes.length) return [notTested('No storage connector configured for this assessment.')];
    return probes.map(outcomeFor);
  },
};
