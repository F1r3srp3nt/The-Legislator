import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { RulePack, type Rule } from '../schemas/rule.ts';
import { canonicalJson, sha256 } from '../util.ts';
import { CHECKS_BY_ID } from '../checks/index.ts';

export interface LoadedRule {
  rule: Rule;
  packId: string;
  contentHash: string;
}

export function ruleHash(rule: Rule): string {
  return sha256(canonicalJson(rule));
}

export interface PackLoadResult {
  packs: RulePack[];
  rules: LoadedRule[];
  errors: string[];
}

/** Loads and validates every `rulepacks/<pack>/pack.json`. Invalid packs are reported, never partially loaded. */
export function loadRulePacks(dir: string): PackLoadResult {
  const packs: RulePack[] = [];
  const rules: LoadedRule[] = [];
  const errors: string[] = [];
  const seen = new Map<string, string>();
  for (const entry of readdirSync(dir).sort()) {
    const file = join(dir, entry, 'pack.json');
    try {
      if (!statSync(join(dir, entry)).isDirectory()) continue;
      statSync(file);
    } catch {
      continue;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'));
    } catch (e) {
      errors.push(`${file}: invalid JSON (${(e as Error).message})`);
      continue;
    }
    const parsed = RulePack.safeParse(raw);
    if (!parsed.success) {
      errors.push(`${file}: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
      continue;
    }
    const pack = parsed.data;
    const packErrors: string[] = [];
    for (const rule of pack.rules) {
      if (seen.has(rule.id)) packErrors.push(`${file}: duplicate rule id ${rule.id} (also in ${seen.get(rule.id)})`);
      for (const c of rule.evaluation.checks) {
        if (!CHECKS_BY_ID.has(c)) packErrors.push(`${file}: rule ${rule.id} references unknown check "${c}"`);
      }
    }
    if (packErrors.length) {
      errors.push(...packErrors);
      continue;
    }
    for (const rule of pack.rules) {
      seen.set(rule.id, pack.id);
      rules.push({ rule, packId: pack.id, contentHash: ruleHash(rule) });
    }
    packs.push(pack);
  }
  return { packs, rules, errors };
}

export interface FieldChange {
  path: string;
  before: unknown;
  after: unknown;
}

/** Field-level diff of two JSON values (paths use dot notation; arrays compared by index). */
export function diffJson(before: unknown, after: unknown, path = ''): FieldChange[] {
  if (canonicalJson(before) === canonicalJson(after)) return [];
  const isObj = (v: unknown) => v !== null && typeof v === 'object';
  if (isObj(before) && isObj(after) && Array.isArray(before) === Array.isArray(after)) {
    const keys = new Set([...Object.keys(before as object), ...Object.keys(after as object)]);
    const out: FieldChange[] = [];
    for (const k of [...keys].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) {
      out.push(
        ...diffJson((before as Record<string, unknown>)[k], (after as Record<string, unknown>)[k], path ? `${path}.${k}` : k),
      );
    }
    return out;
  }
  return [{ path: path || '(root)', before, after }];
}

export type RuleChangeKind = 'added' | 'modified' | 'removed';

export interface RuleChange {
  kind: RuleChangeKind;
  ruleId: string;
  packId: string;
  fromVersion: number | null;
  toVersion: number | null;
  fromHash: string | null;
  toHash: string | null;
  fields: FieldChange[];
  /** Changes that alter who is covered or how results are produced need special attention. */
  material: boolean;
  warnings: string[];
}

const MATERIAL_PREFIXES = ['status', 'applicability', 'evaluation', 'jurisdiction', 'source.provision', 'source.effectiveDate', 'source.applicationDate', 'consequences', 'category'];

export function computeRuleChanges(
  active: Map<string, { rule: Rule; packId: string; contentHash: string }>,
  incoming: LoadedRule[],
  { includeRemovals = true }: { includeRemovals?: boolean } = {},
): RuleChange[] {
  const changes: RuleChange[] = [];
  const incomingIds = new Set<string>();
  for (const inc of incoming) {
    incomingIds.add(inc.rule.id);
    const cur = active.get(inc.rule.id);
    if (!cur) {
      changes.push({ kind: 'added', ruleId: inc.rule.id, packId: inc.packId, fromVersion: null, toVersion: inc.rule.version, fromHash: null, toHash: inc.contentHash, fields: [], material: true, warnings: [] });
      continue;
    }
    if (cur.contentHash === inc.contentHash) continue;
    const fields = diffJson(cur.rule, inc.rule);
    const warnings: string[] = [];
    if (inc.rule.version <= cur.rule.version) {
      warnings.push(`Content changed but version did not increase (${cur.rule.version} → ${inc.rule.version}). Bump the version and add a revisionHistory entry.`);
    }
    const material = fields.some((f) => MATERIAL_PREFIXES.some((p) => f.path === p || f.path.startsWith(`${p}.`)));
    changes.push({ kind: 'modified', ruleId: inc.rule.id, packId: inc.packId, fromVersion: cur.rule.version, toVersion: inc.rule.version, fromHash: cur.contentHash, toHash: inc.contentHash, fields, material, warnings });
  }
  if (includeRemovals) {
    for (const [id, cur] of active) {
      if (!incomingIds.has(id)) {
        changes.push({ kind: 'removed', ruleId: id, packId: cur.packId, fromVersion: cur.rule.version, toVersion: null, fromHash: cur.contentHash, toHash: null, fields: [], material: true, warnings: ['Rule removed from pack. Prefer status "repealed"/"superseded" to keep history explicit.'] });
      }
    }
  }
  return changes;
}
