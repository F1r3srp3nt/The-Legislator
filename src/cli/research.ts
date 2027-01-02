/** `legislator research`: official sources, product dossiers and proposed actions. Writes local files only. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { buildActionPackage } from '../core/research/actions.ts';
import { evaluateResearch, sourceState } from '../core/research/evaluate.ts';
import { renderDossierHtml } from '../core/research/html.ts';
import { ResearchSubject } from '../core/research/schema.ts';
import { checkLibrary, DEFAULT_LIBRARY, loadLibrary, snapshotPath } from '../research/library.ts';
import { runProbes } from '../research/probe.ts';
import { retrieveSource } from '../research/retrieve.ts';
import { readGitCommit } from '../scanner/repository.ts';

export const RESEARCH_HELP = `  legislator research sources fetch [--id <source>]     Retrieve official legal texts
  legislator research sources status [--as-of <date>]
  legislator research validate                          Check every quote against the official text
  legislator research evaluate --subject <subject.json> --instrument <id> [--repo <path>]
                    [--as-of <date>] [--out <dir>]    Write a dossier and non-executable proposals`;

const today = () => new Date().toISOString().slice(0, 10);

export async function cmdResearch(argv: string[], fail: (m: string) => never): Promise<void> {
  const { values: v, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { library: { type: 'string', default: DEFAULT_LIBRARY }, id: { type: 'string' }, subject: { type: 'string' }, instrument: { type: 'string' }, repo: { type: 'string' }, 'as-of': { type: 'string' }, out: { type: 'string', default: 'out/research' } },
  });
  const asOf = v['as-of'] ?? today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf) || Number.isNaN(Date.parse(asOf))) fail('--as-of must be a date such as 2027-01-31');
  const library = loadLibrary(v.library);
  switch (positionals.join(' ')) {
    case 'sources fetch': {
      const chosen = library.sources.filter((s) => !v.id || s.source.id === v.id);
      if (!chosen.length) fail(`unknown source ${v.id}`);
      // One act at a time: these are public services.
      for (const { source, snapshot } of chosen) {
        try {
          const r = await retrieveSource(source, snapshot);
          writeFileSync(snapshotPath(v.library, source.id), JSON.stringify(r.snapshot, null, 1) + '\n');
          console.log(`${source.id}: ${r.snapshot.provisions.length} provisions, ${r.snapshot.bytes} bytes, sha256 ${r.snapshot.contentSha256.slice(0, 16)}`);
          for (const w of [...r.warnings, ...r.missing.map((m) => `${m} was not found in the document`)]) console.log(`  ! ${w}`);
        } catch (e) {
          process.exitCode = 1;
          console.log(`${source.id}: UNAVAILABLE (${(e as Error).message})${snapshot ? `; keeping the copy from ${snapshot.retrievedAt.slice(0, 10)}` : ''}`);
        }
      }
      return;
    }
    case 'sources status':
      for (const b of library.sources) {
        const s = sourceState(b, asOf);
        console.log(`${b.source.id.padEnd(24)} ${s.state.padEnd(12)} ${s.reason}`);
      }
      return;
    case 'validate': {
      const problems = checkLibrary(library);
      if (problems.length) fail(`research library:\n${problems.join('\n')}`);
      console.log(`OK: ${library.sources.length} sources, ${library.instruments.length} instruments, ${library.instruments.reduce((n, i) => n + i.requirements.length, 0)} requirements; every quote found in the official text`);
      return;
    }
    case 'evaluate': {
      if (!v.subject || !v.instrument) fail('--subject and --instrument are required');
      const instrument = library.instruments.find((i) => i.id === v.instrument) ?? fail(`unknown instrument ${v.instrument}; available: ${library.instruments.map((i) => i.id).join(', ')}`);
      const subject = ResearchSubject.parse(JSON.parse(readFileSync(v.subject!, 'utf8')));
      if (v.repo) {
        const { commit } = readGitCommit(v.repo);
        if (subject.commit && commit && subject.commit !== commit) fail(`the source tree is at ${commit}, but the subject describes ${subject.commit}`);
        subject.commit ||= commit;
      }
      const used = new Set([instrument.sourceId, ...instrument.milestones.flatMap((m) => m.claims.map((c) => c.citation.sourceId)), ...instrument.consequences.flatMap((c) => c.citations.map((x) => x.sourceId)), ...instrument.requirements.flatMap((r) => [...r.citations, ...r.applicability.exceptions.flatMap((e) => e.citation ?? [])].map((c) => c.sourceId))]);
      const dossier = evaluateResearch({ subject, instrument, sources: library.sources.filter((s) => used.has(s.source.id)), probes: runProbes(instrument, v.repo ?? null), asOf, generatedAt: new Date().toISOString() });
      const pkg = buildActionPackage(dossier, instrument, subject.developmentApplication);
      mkdirSync(v.out, { recursive: true });
      const base = join(v.out, `${subject.key}-${instrument.id}`);
      writeFileSync(`${base}.dossier.json`, JSON.stringify(dossier, null, 2) + '\n');
      writeFileSync(`${base}.actions.json`, JSON.stringify(pkg, null, 2) + '\n');
      writeFileSync(`${base}.html`, renderDossierHtml(dossier, pkg));
      for (const i of dossier.items) console.log(`${i.requirementId.padEnd(34)} ${i.timing.state.padEnd(15)} ${i.applicability.status.padEnd(15)} ${i.position}`);
      console.log(`\n${dossier.questions.length} questions, ${pkg.proposals.length} proposed actions (not executable)\n${base}.html`);
      return;
    }
    default:
      fail(`usage:\n${RESEARCH_HELP}`);
  }
}
