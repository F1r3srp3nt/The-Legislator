import { esc, STAR_SVG } from '../report/html.ts';
import { uniq } from '../util.ts';
import type { ActionPackage } from './actions.ts';
import type { Dossier, DossierItem } from './schema.ts';

const POSITION: Record<DossierItem['position'], string> = {
  evidence_gap: 'Evidence not located',
  evidence_located: 'Evidence located, not judged',
  no_gap_assessed: 'Needs evidence from a person',
  does_not_appear_to_apply: 'Does not appear to apply',
  cannot_determine: 'Cannot be determined',
};
const TIMING = { in_application: 'In application since', future: 'Applies from', unresolved: 'Date unresolved' };
const NATURE = { legal_text: 'Legal text', interpretation: 'Interpretation', proposed_legislation: 'Proposed legislation, not law' };
const APPLIES = { applicable: 'Appears to apply', not_applicable: 'Does not appear to apply', unknown: 'Unknown' };

const STYLE = `
:root{--bg:#141619;--panel:#1c1f24;--line:#343941;--text:#e7e9ec;--muted:#a9b0ba;--chrome:#d3d8df;--accent:#d8c690;--link:#9ecbff;--gap:#f3c969;--now:#ff9e95}
@media (prefers-color-scheme:light){:root{--bg:#fff;--panel:#f6f7f9;--line:#d5d9df;--text:#1b1e23;--muted:#555d68;--chrome:#22262c;--accent:#75601a;--link:#0b57a4;--gap:#7a5600;--now:#a52a1f}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header,main{max-width:960px;margin:0 auto;padding:24px 20px}header{border-bottom:1px solid var(--line)}
.brand{display:flex;gap:10px;align-items:center;color:var(--accent);font-weight:650}h1{font-size:26px;line-height:1.25;margin:14px 0 4px}h2{font-size:20px;margin:36px 0 10px;color:var(--chrome)}h3{font-size:17px;margin:0 0 6px}
.notice{border-left:3px solid var(--accent);padding:8px 14px;background:var(--panel)}.muted{color:var(--muted);font-size:14px}
.card{border:1px solid var(--line);background:var(--panel);border-radius:8px;padding:16px;margin:14px 0}.tags{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 10px}.tag{border:1px solid currentColor;border-radius:999px;padding:1px 9px;font-size:13px}
.gap{color:var(--gap)}.now{color:var(--now)}blockquote{margin:8px 0;padding:4px 12px;border-left:2px solid var(--line)}
dl{display:grid;grid-template-columns:170px 1fr;gap:6px 14px;margin:10px 0}dt{color:var(--muted)}dd{margin:0;min-width:0;overflow-wrap:anywhere}ul{margin:4px 0;padding-left:20px}a{color:var(--link)}code{font-size:13px;overflow-wrap:anywhere}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:15px}th,td{border-bottom:1px solid var(--line);padding:8px;text-align:left;vertical-align:top}
@media (max-width:640px){dl{grid-template-columns:1fr;gap:2px}dd{margin-bottom:8px}}
@media print{.card{break-inside:avoid}}
`;

const list = (xs: string[]) => (xs.length ? `<ul>${xs.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '<span class="muted">None recorded</span>');
const cite = (c: { url: string; ref: string; point: string; quote: string }) => `<blockquote>“${esc(c.quote)}”<br><a href="${esc(c.url)}" rel="noopener noreferrer">${esc(`${c.ref}${c.point}`)}</a></blockquote>`;

export function renderDossierHtml(d: Dossier, pkg: ActionPackage): string {
  const count = (p: DossierItem['position']) => d.items.filter((i) => i.position === p).length;
  const item = (i: DossierItem) => `<section class="card" id="${esc(i.requirementId)}"><h3>${esc(i.title)}</h3>
<div class="tags"><span class="tag ${i.position === 'evidence_gap' ? 'gap' : ''}">${POSITION[i.position]}</span><span class="tag ${i.timing.state === 'in_application' ? 'now' : ''}">${TIMING[i.timing.state]} ${esc(i.timing.date ?? '')}</span><span class="tag">${NATURE[i.nature]}</span><span class="tag">${esc(i.confidence)} confidence</span></div>
<p>${esc(i.summary)}</p>${i.citations.map(cite).join('')}
<dl><dt>Applicability</dt><dd>${APPLIES[i.applicability.status]}. ${esc(i.applicability.reasoning)}</dd>
<dt>Exclusions</dt><dd>${list(i.applicability.exceptions)}</dd>
<dt>Evidence located</dt><dd>${list(i.evidence.filter((e) => e.outcome === 'located').flatMap((e) => e.matches.slice(0, 2).map((m) => `${e.looksFor}: ${m.path}${m.line ? `:${m.line}` : ''}${e.strength === 'lead' ? ' (lead only)' : ''}`)))}</dd>
<dt>Evidence still needed</dt><dd>${list(i.missingEvidence)}</dd>
<dt>Potential gap</dt><dd>${esc(i.potentialGap)}</dd>
<dt>Unresolved</dt><dd>${list(i.unresolved)}</dd>
<dt>Recommended action</dt><dd>${esc(i.recommendedAction)}</dd>
<dt>Human review</dt><dd>Required, pending</dd></dl></section>`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${esc(d.product.name)}: ${esc(d.instrument.title)}</title><style>${STYLE}</style></head><body>
<header><div class="brand">${STAR_SVG} The Legislator ★</div><h1>${esc(d.product.name)} and the ${esc(d.instrument.title)}</h1><p class="muted">Version ${esc(d.product.version)}${d.product.commit ? ` · commit ${esc(d.product.commit.slice(0, 12))}` : ''} · assessed as of ${esc(d.asOf)}</p></header><main>
<p class="notice">${esc(d.notice)}</p>
<h2>Summary</h2><div class="scroll"><table><tr><th>Requirement</th><th>Timing</th><th>Applies</th><th>Position</th></tr>${d.items.map((i) => `<tr><td><a href="#${esc(i.requirementId)}">${esc(i.title)}</a></td><td>${TIMING[i.timing.state]} ${esc(i.timing.date ?? '')}</td><td>${APPLIES[i.applicability.status]}</td><td>${POSITION[i.position]}</td></tr>`).join('')}</table></div>
<p class="muted">${count('evidence_gap')} with evidence not located, ${count('no_gap_assessed')} needing evidence from a person, ${count('cannot_determine')} that cannot be determined, ${count('does_not_appear_to_apply')} that do not appear to apply.</p>
<h2>Questions to answer first</h2>${d.questions.length ? `<ul>${d.questions.map((q) => `<li>${esc(q.question)} <span class="muted">(affects ${q.raisedBy.length} requirement${q.raisedBy.length === 1 ? '' : 's'})</span></li>`).join('')}</ul>` : '<p class="muted">None.</p>'}
<h2>Facts used</h2><p class="muted">Intended market: ${esc(d.product.intendedMarket)}</p><div class="scroll"><table><tr><th>Fact</th><th>Value</th><th>Basis</th><th>Evidence</th></tr>${d.facts.map((f) => `<tr><td>${esc(f.key)}</td><td>${esc(Array.isArray(f.value) ? f.value.join(', ') : f.value)}</td><td>${esc(f.basis.replace('_', ' '))}${f.note ? `<br><span class="gap">${esc(f.note)}</span>` : ''}</td><td>${esc(f.evidence)}</td></tr>`).join('')}</table></div>
${d.observations.length ? `<h2>Observations</h2>${list(d.observations)}` : ''}
<h2>Requirements</h2>${d.items.map(item).join('')}
<h2>Proposed actions (${pkg.proposals.length})</h2><p class="muted">${esc(pkg.notice)}</p>${pkg.proposals.map((a) => `<section class="card"><h3>${esc(a.task.title)}</h3><div class="tags"><span class="tag">${esc(a.risk.level)} risk</span><span class="tag ${a.urgency.level === 'now' ? 'now' : ''}">${esc(a.urgency.rationale)}</span><span class="tag">Not executable</span></div><p>${esc(a.task.description)}</p><dl><dt>Accepted when</dt><dd>${list(a.acceptanceCriteria)}</dd><dt>Evidence required</dt><dd>${list(a.requiredEvidence)}</dd><dt>Responsible</dt><dd>${esc(a.responsible.role)}, ${esc(a.responsible.application)}</dd><dt>Depends on</dt><dd>${list(a.dependencies)}</dd><dt>Verification</dt><dd>${list(a.verification.steps)}</dd><dt>Rollback</dt><dd>${list(a.rollback)}</dd><dt>Separate authorization</dt><dd>${list(a.permissions.separateAuthorization)}</dd><dt>Approvals</dt><dd>Legal review, founder approval and legal verification: all pending</dd><dt>Action ID</dt><dd><code>${esc(a.id)}</code></dd></dl></section>`).join('')}
${d.consequences.length ? `<h2>Consequences in the law</h2>${d.consequences.map((c) => `<p>${esc(c.summary)}</p>${c.citations.map(cite).join('')}`).join('')}` : ''}
<h2>Sources</h2><div class="scroll"><table><tr><th>Source</th><th>State</th><th>Retrieved</th><th>EEA</th></tr>${d.sources.map((s) => `<tr><td><a href="${esc(s.officialUrl)}" rel="noopener noreferrer">${esc(s.title)}</a><br><span class="muted">${esc(s.identifier)} · SHA-256 <code>${esc(s.contentSha256?.slice(0, 16) ?? 'none')}</code></span></td><td>${esc(s.state)}<br><span class="muted">${esc(s.stateReason)}</span></td><td>${esc(s.retrievedAt?.slice(0, 10) ?? 'never')}</td><td>${esc(s.eea.status)}<br><span class="muted">${esc(s.eea.note)}</span></td></tr>`).join('')}</table></div>
<h3 style="margin-top:24px">Later acts that were considered</h3>${list(uniq(d.sources.flatMap((s) => s.related.filter((r) => r.assessed).map((r) => `${r.identifier}: ${r.assessed}`))))}
<h2>Limitations</h2>${list(d.limitations)}</main></body></html>`;
}
