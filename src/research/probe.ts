/**
 * Looks for evidence in a local source tree. Reads files only: nothing is executed, symlinks are not
 * followed, and file content is untrusted data that is redacted, shortened and never interpreted.
 */
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { redactText } from '../core/redact.ts';
import { sha256, truncate } from '../core/util.ts';
import type { Instrument, ProbeResult } from '../core/research/schema.ts';

const SKIP = new Set(['node_modules', '.git', 'vendor', 'dist', 'build', 'out', 'bin', 'obj', 'target', 'Pods', '.gradle', '.venv', 'venv', 'coverage', 'DerivedData']);
const TEXT = /(^|\/)(LICEN[SC]E|NOTICE|COPYING|CODEOWNERS|SECURITY)$|\.(md|txt|json|ya?ml|toml|xml|props|targets|csproj|sln|cs|ts|tsx|js|mjs|cjs|py|rs|go|java|kt|swift|sql|plist|xcprivacy|gradle|sh|ps1|html|cfg|ini|template|lock)$/i;
const MAX_FILES = 20_000;
const MAX_BYTES = 1_000_000;
const MAX_MATCHES = 5;

function walk(root: string): string[] {
  const files: string[] = [];
  const stack = [root];
  while (stack.length && files.length < MAX_FILES) {
    const dir = stack.pop()!;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isSymbolicLink()) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) stack.push(p);
      } else if (e.isFile()) files.push(p);
    }
  }
  return files.sort();
}

export function runProbes(instrument: Instrument, repo: string | null): ProbeResult[] {
  const probes = instrument.requirements.flatMap((r) => r.probes.map((p) => ({ requirementId: r.id, p })));
  if (!repo) return probes.map(({ requirementId, p }) => ({ requirementId, probeId: p.id, looksFor: p.looksFor, strength: p.strength, outcome: 'not_run', filesSearched: 0, matches: [] }));
  const root = realpathSync(repo);
  const files = walk(root).map((abs) => ({ abs, rel: relative(root, abs).split(sep).join('/') }));
  const cache = new Map<string, { lines: string[]; hash: string } | null>();
  const load = (abs: string, rel: string) => {
    if (!cache.has(abs)) {
      const ok = lstatSync(abs).size <= MAX_BYTES;
      const buf = ok ? readFileSync(abs) : null;
      cache.set(abs, buf && { lines: TEXT.test(rel) ? buf.toString('utf8').split(/\r?\n/) : [], hash: sha256(buf) });
    }
    return cache.get(abs)!;
  };
  return probes.map(({ requirementId, p }) => {
    const path = new RegExp(p.path, 'i');
    const line = p.line ? new RegExp(p.line, 'i') : null;
    const candidates = files.filter((f) => path.test(f.rel));
    const matches: ProbeResult['matches'] = [];
    for (const f of candidates) {
      if (matches.length >= MAX_MATCHES) break;
      const c = load(f.abs, f.rel);
      if (!c) continue;
      if (!line) {
        matches.push({ path: f.rel, line: null, excerpt: '', fileSha256: c.hash });
        continue;
      }
      const i = c.lines.findIndex((l) => l.length < 5000 && line.test(l));
      if (i >= 0) matches.push({ path: f.rel, line: i + 1, excerpt: truncate(redactText(c.lines[i].trim()).text, 240), fileSha256: c.hash });
    }
    return { requirementId, probeId: p.id, looksFor: p.looksFor, strength: p.strength, outcome: matches.length ? 'located' : 'not_located', filesSearched: candidates.length, matches };
  });
}
