/**
 * Static repository inspector. Reads files only — never executes, builds or
 * installs anything, never follows symlinks, and bounds file count and size.
 * Repository content is untrusted data.
 */
import { lstatSync, readdirSync, readFileSync, existsSync, realpathSync } from 'node:fs';
import { join, relative, basename, resolve, sep } from 'node:path';
import type { Budget } from '../core/schemas/assessment.ts';
import type { DependencyRecord, RepoInspection, SourceHit } from '../core/inputs.ts';
import { detectInjection } from './website.ts';
import { redactText } from '../core/redact.ts';

const SKIP_DIRS = new Set(['node_modules', '.git', 'vendor', 'dist', 'build', 'out', '.next', '.nuxt', 'target', 'Pods', '.gradle', '.venv', 'venv', '__pycache__', 'coverage', '.idea', '.vscode', 'DerivedData']);
const TEXT_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|py|rb|go|java|kt|kts|swift|m|mm|cs|php|rs|dart|scala|sql|ya?ml|json|toml|xml|plist|gradle|md|txt|env\.example|tf|ini|cfg|conf|properties|html|vue|svelte)$/i;

const DELETION_PATTERNS: Array<{ kind: string; re: RegExp }> = [
  { kind: 'account_deletion_handler', re: /\b(delete|remove|erase|purge|destroy)_?(user|account|customer|profile|member)s?\b|\b(delete|remove|erase|purge)(User|Account|Customer|Profile|Member)s?\b/ },
  { kind: 'erasure_request', re: /right[_ -]to[_ -](be[_ -])?(forgotten|erasure)|gdpr[_ -]?(erase|erasure|delete)|data[_ -]?deletion[_ -]?request|dsar/i },
  { kind: 'delete_endpoint', re: /(router|app|api)\.(delete)\(\s*['"`][^'"`]*(user|account|me)\b/i },
];
const RETENTION_PATTERNS: Array<{ kind: string; re: RegExp }> = [
  { kind: 'ttl_index', re: /expireAfterSeconds|\bTTL\b\s*[:=]|time_to_live|ttl_seconds/i },
  { kind: 'storage_lifecycle', re: /LifecycleConfiguration|lifecycle_rule|"Expiration"\s*:|expiration_days|NoncurrentVersionExpiration/i },
  { kind: 'retention_setting', re: /retention[_ -]?(days|period|policy|months)|RETENTION_[A-Z_]+|log_retention|backup_retention/i },
];

function readHead(path: string): string {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    return '';
  }
}

/** Reads the current commit without invoking git. */
export function readGitCommit(root: string): { commit: string; ref: string } {
  const gitDir = join(root, '.git');
  if (!existsSync(gitDir)) return { commit: '', ref: '' };
  const head = readHead(join(gitDir, 'HEAD'));
  if (/^[0-9a-f]{40}$/.test(head)) return { commit: head, ref: '(detached)' };
  const m = head.match(/^ref: (refs\/[\w./-]+)$/);
  if (!m || m[1].includes('..')) return { commit: '', ref: '' };
  const loose = readHead(join(gitDir, ...m[1].split('/')));
  if (/^[0-9a-f]{40}$/.test(loose)) return { commit: loose, ref: m[1] };
  const packed = readHead(join(gitDir, 'packed-refs'));
  const line = packed.split('\n').find((l) => l.endsWith(` ${m[1]}`));
  return { commit: line?.slice(0, 40) ?? '', ref: m[1] };
}

function parseManifest(rel: string, name: string, content: string): DependencyRecord[] {
  const deps: DependencyRecord[] = [];
  const add = (ecosystem: string, n: string) => n && deps.length < 2000 && deps.push({ ecosystem, name: n.trim(), manifest: rel });
  try {
    if (name === 'package.json') {
      const j = JSON.parse(content);
      for (const k of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) for (const d of Object.keys(j[k] ?? {})) add('npm', d);
    } else if (name === 'requirements.txt') {
      for (const l of content.split('\n')) add('pypi', l.split(/[=<>~!;\[ #]/)[0]);
    } else if (name === 'pyproject.toml') {
      for (const m of content.matchAll(/^\s*"?([A-Za-z0-9_.-]+)\s*(?:[=<>~!]|"\s*[,\]]|=\s*["{])/gm)) add('pypi', m[1]);
    } else if (name === 'go.mod') {
      for (const m of content.matchAll(/^\s*(?:require\s+)?([\w.-]+\.[\w.-]+\/[\w./-]+)\s+v/gm)) add('go', m[1]);
    } else if (name === 'Gemfile') {
      for (const m of content.matchAll(/^\s*gem\s+['"]([^'"]+)['"]/gm)) add('rubygems', m[1]);
    } else if (name === 'Podfile') {
      for (const m of content.matchAll(/^\s*pod\s+['"]([^'"/]+)/gm)) add('cocoapods', m[1]);
    } else if (name === 'Package.swift') {
      for (const m of content.matchAll(/\.package\(\s*(?:name:\s*"[^"]*",\s*)?url:\s*"[^"]*\/([^"/]+?)(?:\.git)?"/g)) add('swiftpm', m[1]);
      for (const m of content.matchAll(/\.product\(\s*name:\s*"([^"]+)"/g)) add('swiftpm', m[1]);
    } else if (/^build\.gradle(\.kts)?$/.test(name)) {
      for (const m of content.matchAll(/(?:implementation|api|compile|kapt)\s*\(?\s*['"]([\w.-]+:[\w.-]+)(?::[^'"]*)?['"]/g)) add('maven', m[1]);
    } else if (name === 'pubspec.yaml') {
      let inDeps = false;
      for (const l of content.split('\n')) {
        if (/^(dev_)?dependencies:/.test(l)) inDeps = true;
        else if (/^\S/.test(l)) inDeps = false;
        else if (inDeps) {
          const m = l.match(/^\s{2}([a-z0-9_]+):/);
          if (m) add('pub', m[1]);
        }
      }
    } else if (name === 'composer.json') {
      const j = JSON.parse(content);
      for (const d of Object.keys({ ...(j.require ?? {}), ...(j['require-dev'] ?? {}) })) add('packagist', d);
    }
  } catch {
    /* malformed manifest: ignored, still listed as manifest */
  }
  return deps;
}

const MANIFESTS = new Set(['package.json', 'requirements.txt', 'pyproject.toml', 'go.mod', 'Gemfile', 'Podfile', 'Package.swift', 'build.gradle', 'build.gradle.kts', 'pubspec.yaml', 'composer.json']);

export interface RepoInspectOptions {
  path: string;
  budget: Budget;
  signal?: AbortSignal;
  /** Server mode: path must be inside one of these roots. */
  allowedRoots?: string[];
}

export function inspectRepository(opts: RepoInspectOptions): RepoInspection {
  const root = resolve(opts.path);
  const out: RepoInspection = { root: basename(root), inspectedAt: new Date().toISOString(), commit: '', ref: '', completeness: 'complete', filesInspected: 0, errors: [], manifests: [], dependencies: [], permissions: [], privacyManifests: [], deletionSignals: [], retentionSignals: [], docs: [], injectionSignals: [] };
  const refuse = (message: string) => {
    out.completeness = 'failed';
    out.errors.push(message);
    return out;
  };
  const realRoot = (r: string) => {
    try {
      return realpathSync(r);
    } catch {
      return resolve(r);
    }
  };
  const roots = opts.allowedRoots;
  const inside = (p: string, r: string) => p === r || p.startsWith(r.endsWith(sep) ? r : r + sep);
  // Every path outside the roots gets the same answer, whether or not it exists.
  const outside = 'Repository path is outside the configured allowed roots.';
  let real: string;
  try {
    real = realpathSync(root);
  } catch (e) {
    if (roots && !roots.some((r) => inside(root, resolve(r)) || inside(root, realRoot(r)))) return refuse(outside);
    return refuse(`Repository path not readable: ${(e as Error).message}`);
  }
  if (roots && !roots.some((r) => inside(real, realRoot(r)))) return refuse(outside);
  if (!lstatSync(real).isDirectory()) return refuse('Repository path not readable: not a directory');
  Object.assign(out, readGitCommit(real));

  const stack = [real];
  const hit = (list: SourceHit[], rel: string, lineNo: number, kind: string, line: string) => {
    if (list.length < 200) list.push({ file: rel, line: lineNo, kind, excerpt: redactText(line.trim().slice(0, 160)).text });
  };
  while (stack.length) {
    if (opts.signal?.aborted) {
      out.completeness = 'cancelled';
      break;
    }
    const dir = stack.pop()!;
    let entries: string[];
    try {
      entries = readdirSync(dir).sort();
    } catch (e) {
      out.errors.push(`${relative(real, dir)}: ${(e as Error).message}`);
      continue;
    }
    for (const name of entries) {
      const full = join(dir, name);
      const rel = relative(real, full);
      let st;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue; // never follow symlinks
      if (st.isDirectory()) {
        if (!SKIP_DIRS.has(name)) stack.push(full);
        continue;
      }
      if (!st.isFile()) continue;
      if (out.filesInspected >= opts.budget.maxRepoFiles) {
        out.completeness = 'budget_exhausted';
        stack.length = 0;
        break;
      }
      const isManifest = MANIFESTS.has(name);
      const isAndroidManifest = name === 'AndroidManifest.xml';
      const isPlist = name === 'Info.plist';
      const isPrivacyManifest = name === 'PrivacyInfo.xcprivacy';
      if (isPrivacyManifest) out.privacyManifests.push(rel);
      if (!(isManifest || isAndroidManifest || isPlist || TEXT_EXT.test(name))) continue;
      if (st.size > opts.budget.maxRepoFileBytes) {
        out.errors.push(`Skipped large file (${st.size} bytes): ${rel}`);
        continue;
      }
      let content: string;
      try {
        content = readFileSync(full, 'utf8');
      } catch {
        continue;
      }
      out.filesInspected++;
      if (isManifest) {
        out.manifests.push(rel);
        out.dependencies.push(...parseManifest(rel, name, content));
      }
      if (isAndroidManifest) {
        for (const m of content.matchAll(/<uses-permission(?:-sdk-\d+)?\s+[^>]*android:name="([^"]+)"/g)) out.permissions.push({ permission: m[1].replace(/^android\.permission\./, ''), file: rel, platform: 'android' });
      }
      if (isPlist) {
        for (const m of content.matchAll(/<key>(NS[A-Za-z]+UsageDescription)<\/key>/g)) out.permissions.push({ permission: m[1], file: rel, platform: 'ios' });
      }
      const isDoc = /\.(md|txt)$/i.test(name);
      if (isDoc) {
        const lower = content.toLowerCase();
        const topics = [
          /delet|erasure|sletting/.test(lower) ? 'deletion' : '',
          /retention|retain|oppbevar/.test(lower) ? 'retention' : '',
          /privacy|personvern|gdpr/.test(lower) ? 'privacy' : '',
        ].filter(Boolean);
        if (topics.length) out.docs.push({ file: rel, topics });
      }
      const lines = content.split('\n');
      for (let i = 0; i < lines.length && i < 20000; i++) {
        const line = lines[i];
        if (line.length > 2000) continue;
        if (!isDoc) {
          for (const p of DELETION_PATTERNS) if (p.re.test(line)) { hit(out.deletionSignals, rel, i + 1, p.kind, line); break; }
          for (const p of RETENTION_PATTERNS) if (p.re.test(line)) { hit(out.retentionSignals, rel, i + 1, p.kind, line); break; }
        }
      }
      for (const s of detectInjection(content.slice(0, 200_000))) if (out.injectionSignals.length < 20) out.injectionSignals.push({ file: rel, line: 0, kind: 'instruction_like_text', excerpt: redactText(s).text });
    }
  }
  return out;
}
