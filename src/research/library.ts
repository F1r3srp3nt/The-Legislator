/** Loads the research library from disk and checks every quotation against the official text. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Instrument, ResearchSource, SourceSnapshot } from '../core/research/schema.ts';
import { quoteIsVerbatim, type SourceBundle } from '../core/research/evaluate.ts';

export const DEFAULT_LIBRARY = resolve(import.meta.dirname, '../../research');

export interface Library {
  sources: SourceBundle[];
  instruments: Instrument[];
}

const readJson = (p: string): unknown => JSON.parse(readFileSync(p, 'utf8'));

export const snapshotPath = (dir: string, sourceId: string) => join(dir, 'sources', `${sourceId}.snapshot.json`);

export function loadLibrary(dir: string = DEFAULT_LIBRARY): Library {
  const sources = ResearchSource.array()
    .parse(readJson(join(dir, 'sources', 'register.json')))
    .map((source) => {
      const p = snapshotPath(dir, source.id);
      if (!existsSync(p)) return { source, snapshot: null };
      const snapshot = SourceSnapshot.parse(readJson(p));
      // The register is regenerated on every retrieval; the assessments are kept with the source.
      snapshot.currency.related = snapshot.currency.related.map((r) => ({ ...r, assessed: source.assessedActs[r.identifier] }));
      return { source, snapshot };
    });
  const folder = join(dir, 'instruments');
  const instruments = (existsSync(folder) ? readdirSync(folder) : []).filter((f) => f.endsWith('.json')).sort().map((f) => Instrument.parse(readJson(join(folder, f))));
  return { sources, instruments };
}

/** Structural and citation problems. A library with problems is not used for an evaluation. */
export function checkLibrary({ sources, instruments }: Library): string[] {
  const byId = new Map(sources.map((s) => [s.source.id, s]));
  const problems: string[] = [];
  for (const i of instruments) {
    const ids = new Set(i.requirements.map((r) => r.id));
    if (ids.size !== i.requirements.length) problems.push(`${i.id}: duplicate requirement id`);
    const quotes = [...i.milestones.flatMap((m) => m.claims.map((c) => ({ at: `milestone ${m.id}`, c: c.citation }))), ...i.consequences.flatMap((c) => c.citations.map((x) => ({ at: 'consequences', c: x }))), ...i.requirements.flatMap((r) => [...r.citations, ...r.applicability.exceptions.flatMap((e) => e.citation ?? [])].map((c) => ({ at: r.id, c })))];
    for (const { at, c } of quotes) if (!quoteIsVerbatim(c, byId.get(c.sourceId)?.snapshot ?? null)) problems.push(`${i.id} ${at}: quote not found in ${c.sourceId} ${c.ref}: "${c.quote.slice(0, 70)}"`);
    for (const r of i.requirements) {
      if (!i.milestones.some((m) => m.id === r.appliesFrom)) problems.push(`${i.id} ${r.id}: unknown milestone ${r.appliesFrom}`);
      for (const d of r.action?.dependsOn ?? []) if (!ids.has(d)) problems.push(`${i.id} ${r.id}: depends on unknown requirement ${d}`);
      for (const p of r.probes) for (const re of [p.path, p.line]) try { if (re) new RegExp(re); } catch { problems.push(`${i.id} ${r.id}: probe ${p.id} is not a valid pattern`); }
    }
  }
  return problems;
}
