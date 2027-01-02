import type { CheckDefinition, CheckOutcome, EvidenceDraft } from './types.ts';
import { notTested } from './types.ts';
import { vendorForPackage, type Vendor } from '../catalog/vendors.ts';
import { PERMISSION_CATEGORIES, findTerms } from '../catalog/lexicon.ts';
import { policyText, vendorDisclosure } from './helpers.ts';
import type { RepoInspection } from '../inputs.ts';

const NO_REPO = 'No repository in scope.';

function base(repo: RepoInspection, partial: Partial<CheckOutcome>): CheckOutcome {
  const limitations = [`Static inspection of ${repo.filesInspected} file(s); code was not executed or built.`];
  if (repo.completeness !== 'complete') limitations.push(`Repository inspection ended with status "${repo.completeness}".`);
  return {
    result: 'inconclusive',
    summary: '',
    observed: '',
    expected: '',
    confidence: 'medium',
    severity: 'medium',
    component: `repository${repo.commit ? `@${repo.commit.slice(0, 12)}` : ''}`,
    key: 'main',
    limitations,
    evidence: [],
    ...partial,
  };
}

function sdkVendors(repo: RepoInspection): Array<{ vendor: Vendor; packages: string[]; manifests: string[] }> {
  const map = new Map<string, { vendor: Vendor; packages: string[]; manifests: string[] }>();
  for (const d of repo.dependencies) {
    const v = vendorForPackage(d.name);
    if (!v) continue;
    const cur = map.get(v.id) ?? { vendor: v, packages: [], manifests: [] };
    if (!cur.packages.includes(d.name)) cur.packages.push(d.name);
    if (!cur.manifests.includes(d.manifest)) cur.manifests.push(d.manifest);
    map.set(v.id, cur);
  }
  return [...map.values()].sort((a, b) => a.vendor.id.localeCompare(b.vendor.id));
}

export const repoSdkInventory: CheckDefinition = {
  id: 'repo.thirdparty.sdk-inventory',
  family: 'F04-third-party-recipients',
  title: 'Vendor SDKs in source are reflected in declared providers / privacy notice',
  mode: 'repository',
  kind: 'automated',
  conclusionCeiling: 'potential_risk',
  description: 'Recognises vendor SDKs in dependency manifests and compares them to providers declared in the product profile and (if scanned) the privacy notice.',
  limitations: ['An SDK in source is evidence of a dependency, not proof that personal data is transmitted; it may be unused, disabled, or configured without personal data.'],
  run({ inputs, profile }) {
    const repo = inputs.repository;
    if (!repo || repo.completeness === 'not_run') return [notTested(NO_REPO)];
    const sdks = sdkVendors(repo).filter((s) => s.vendor.personalDataLikely);
    const declared = new Set(profile.providers.map((p) => p.name.toLowerCase()));
    const policy = policyText(inputs.website);
    const rows = sdks.map((s) => ({
      vendor: s.vendor.name,
      packages: s.packages,
      manifests: s.manifests,
      declaredInProfile: [...declared].some((d) => s.vendor.aliases.some((a) => d.includes(a)) || d.includes(s.vendor.name.toLowerCase())),
      policyDisclosure: policy ? vendorDisclosure(policy, s.vendor).level : 'policy_not_scanned',
    }));
    const evidence: EvidenceDraft[] = [{ kind: 'dependency_manifest', collectedAt: repo.inspectedAt, source: repo.manifests.join(', ') || repo.root, summary: 'Vendor SDKs recognised in dependency manifests', data: { sdks: rows, manifests: repo.manifests } }];
    if (!sdks.length) return [base(repo, { result: repo.manifests.length ? 'passed' : 'inconclusive', summary: repo.manifests.length ? 'No recognised personal-data vendor SDKs in dependency manifests.' : 'No dependency manifests found.', observed: `${repo.dependencies.length} dependencies inspected.`, expected: 'Vendors receiving personal data are declared.', confidence: 'medium', severity: 'info', evidence })];
    const gaps = rows.filter((r) => !r.declaredInProfile && r.policyDisclosure !== 'named' && r.policyDisclosure !== 'category');
    if (!gaps.length) return [base(repo, { result: 'passed', summary: 'All recognised vendor SDKs are declared in the profile or privacy notice.', observed: rows.map((r) => r.vendor).join(', '), expected: 'Vendors receiving personal data are declared.', confidence: 'medium', severity: 'info', evidence })];
    return [base(repo, {
      result: 'failed',
      summary: `Vendor SDK(s) not reflected in declared providers or privacy notice: ${gaps.map((g) => g.vendor).join(', ')}.`,
      observed: gaps.map((g) => `${g.vendor} via ${g.packages.join(', ')} in ${g.manifests.join(', ')}`).join('; '),
      expected: 'Each vendor that may receive personal data is identified as a provider and disclosed to users as a recipient (by name or category).',
      confidence: 'low',
      severity: 'medium',
      evidence,
    })];
  },
};

export const repoAiInventory: CheckDefinition = {
  id: 'repo.ai.sdk-inventory',
  family: 'F03-ai-disclosure',
  title: 'AI SDK usage is consistent with the declared AI profile',
  mode: 'repository',
  kind: 'automated',
  conclusionCeiling: 'potential_risk',
  description: 'Detects AI model SDKs in dependency manifests and compares with the profile’s AI declarations so AI-disclosure duties are not missed.',
  limitations: ['Presence of an AI SDK does not show how it is used or whether people interact with it directly.'],
  run({ inputs, profile }) {
    const repo = inputs.repository;
    if (!repo || repo.completeness === 'not_run') return [notTested(NO_REPO)];
    const ai = sdkVendors(repo).filter((s) => s.vendor.category === 'ai_service');
    const evidence: EvidenceDraft[] = [{ kind: 'dependency_manifest', collectedAt: repo.inspectedAt, source: repo.root, summary: 'AI SDKs recognised in dependency manifests', data: { ai: ai.map((a) => ({ vendor: a.vendor.name, packages: a.packages, manifests: a.manifests })), declared: profile.ai } }];
    if (!ai.length) {
      return [base(repo, { result: profile.ai.usesAI === 'yes' ? 'inconclusive' : 'not_applicable', summary: profile.ai.usesAI === 'yes' ? 'Profile declares AI use but no AI SDK was found (may use HTTP APIs or a separate service).' : 'No AI SDKs found.', observed: 'No AI SDKs.', expected: 'n/a', confidence: 'medium', severity: 'info', evidence })];
    }
    if (profile.ai.usesAI === 'no') {
      return [base(repo, { result: 'failed', summary: `Profile declares no AI use, but AI SDKs are present: ${ai.map((a) => a.vendor.name).join(', ')}.`, observed: ai.map((a) => `${a.vendor.name} (${a.packages.join(', ')})`).join('; '), expected: 'The product profile accurately declares AI functions so AI-disclosure requirements are evaluated.', confidence: 'medium', severity: 'medium', evidence })];
    }
    if (profile.ai.usesAI === 'unknown' || profile.ai.chatbot === 'unknown') {
      return [base(repo, { result: 'inconclusive', summary: `AI SDKs present (${ai.map((a) => a.vendor.name).join(', ')}); the profile does not state how AI is used.`, observed: ai.map((a) => a.vendor.name).join(', '), expected: 'AI functions declared in the profile.', confidence: 'medium', severity: 'low', evidence })];
    }
    return [base(repo, { result: 'passed', summary: 'AI SDKs present and AI use is declared in the profile.', observed: ai.map((a) => a.vendor.name).join(', '), expected: 'AI functions declared.', confidence: 'medium', severity: 'info', evidence })];
  },
};

export const repoPermissions: CheckDefinition = {
  id: 'repo.disclosure.permissions',
  family: 'F02-collection-vs-disclosure',
  title: 'Mobile permissions are reflected in the privacy notice',
  mode: 'native_static',
  kind: 'automated',
  conclusionCeiling: 'potential_risk',
  description: 'Reads AndroidManifest.xml permissions and iOS Info.plist usage descriptions and checks the privacy notice mentions the corresponding data categories.',
  limitations: ['Static manifest inspection only — no simulator or physical-device testing. A declared permission may be unused at runtime.'],
  run({ inputs }) {
    const repo = inputs.repository;
    if (!repo || repo.completeness === 'not_run') return [notTested(NO_REPO)];
    if (!repo.permissions.length) return [base(repo, { result: 'not_applicable', summary: 'No mobile permission declarations found.', observed: 'None.', expected: 'n/a', confidence: 'medium', severity: 'info' })];
    const cats = new Map<string, { label: string; perms: string[]; terms: string[] }>();
    for (const p of repo.permissions) {
      const c = PERMISSION_CATEGORIES.find((x) => x.pattern.test(p.permission));
      if (!c) continue;
      const cur = cats.get(c.category) ?? { label: c.label, perms: [], terms: c.policyTerms };
      cur.perms.push(`${p.platform}:${p.permission}`);
      cats.set(c.category, cur);
    }
    const evidence: EvidenceDraft[] = [{ kind: 'config_observation', collectedAt: repo.inspectedAt, source: [...new Set(repo.permissions.map((p) => p.file))].join(', '), summary: 'Declared mobile permissions (static manifest analysis)', data: { permissions: repo.permissions, privacyManifests: repo.privacyManifests } }];
    if (!cats.size) return [base(repo, { result: 'passed', summary: 'Declared permissions do not map to personal-data categories.', observed: repo.permissions.map((p) => p.permission).join(', '), expected: 'n/a', confidence: 'medium', severity: 'info', evidence })];
    const policy = policyText(inputs.website);
    if (!policy) return [base(repo, { result: 'inconclusive', summary: 'Mobile permissions access personal data; no privacy notice was scanned to compare.', observed: [...cats.values()].map((c) => c.label).join(', '), expected: 'Categories disclosed.', confidence: 'low', evidence })];
    const missing = [...cats.values()].filter((c) => !findTerms(policy, c.terms).length);
    if (!missing.length) return [base(repo, { result: 'passed', summary: 'All permission-derived categories are mentioned in the privacy notice.', observed: [...cats.values()].map((c) => c.label).join(', '), expected: 'Categories disclosed.', confidence: 'medium', severity: 'info', evidence })];
    return [base(repo, { result: 'failed', summary: `Permission-derived categories not described: ${missing.map((m) => m.label).join(', ')}.`, observed: missing.map((m) => `${m.label} (${m.perms.join(', ')})`).join('; '), expected: 'Data accessed via device permissions is described in the privacy notice.', confidence: 'medium', severity: 'medium', evidence })];
  },
};

export const repoDeletionSignals: CheckDefinition = {
  id: 'repo.deletion.signals',
  family: 'F05-deletion',
  title: 'Deletion and retention capability is discoverable in source',
  mode: 'repository',
  kind: 'automated',
  conclusionCeiling: 'manual_legal_assessment_required',
  description: 'Locates account-deletion handlers, erasure jobs and retention configuration (e.g. TTLs, lifecycle rules) in source and documentation.',
  limitations: ['Code presence does not prove deletion is executed, complete, or covers backups, replicas, logs and vendors.', 'Active storage, backups and retention schedules must be verified separately (records or connector).'],
  run({ inputs, profile }) {
    const repo = inputs.repository;
    if (!repo || repo.completeness === 'not_run') return [notTested(NO_REPO)];
    const evidence: EvidenceDraft[] = [{ kind: 'source_location', collectedAt: repo.inspectedAt, source: repo.root, summary: 'Deletion and retention signals in source (file:line)', data: { deletion: repo.deletionSignals.slice(0, 30), retention: repo.retentionSignals.slice(0, 30), docs: repo.docs.filter((d) => d.topics.some((t) => t === 'deletion' || t === 'retention')) } }];
    const hasDeletion = repo.deletionSignals.length > 0;
    const hasRetention = repo.retentionSignals.length > 0;
    if (hasDeletion) {
      return [base(repo, {
        result: 'passed',
        summary: `Deletion capability found in source (${repo.deletionSignals.length} location(s))${hasRetention ? ' and retention configuration' : ''}.`,
        observed: repo.deletionSignals.slice(0, 3).map((h) => `${h.file}:${h.line} (${h.kind})`).join('; '),
        expected: 'Personal data can be erased on request and per retention commitments.',
        confidence: 'low',
        severity: 'info',
        evidence,
      })];
    }
    if (repo.completeness !== 'complete') return [base(repo, { result: 'inconclusive', summary: 'Inspection incomplete; no deletion signals found so far.', observed: 'No deletion signals in inspected files.', expected: 'Deletion capability exists.', confidence: 'low', evidence })];
    return [base(repo, {
      result: profile.personalData.accounts === 'no' ? 'inconclusive' : 'failed',
      summary: 'No account deletion or erasure logic was found in the inspected source.',
      observed: `Searched ${repo.filesInspected} file(s) for deletion handlers, erasure jobs and retention settings; none found.`,
      expected: 'Personal data can be erased on request and per retention commitments.',
      confidence: 'low',
      severity: 'medium',
      evidence,
    })];
  },
};

export const REPOSITORY_CHECKS: CheckDefinition[] = [repoSdkInventory, repoAiInventory, repoPermissions, repoDeletionSignals];
