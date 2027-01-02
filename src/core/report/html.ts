import type { Report } from '../schemas/assessment.ts';
import { familyTitle } from '../evaluate.ts';

export function esc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Only http(s) links are rendered as anchors; anything else is shown as text. */
function link(url: string, label?: string): string {
  return /^https?:\/\//i.test(url) ? `<a href="${esc(url)}" rel="noopener noreferrer">${esc(label ?? url)}</a>` : esc(label ?? url);
}

export const CATEGORY_LABEL: Record<string, string> = {
  suspected_violation: 'Suspected violation',
  potential_risk: 'Potential risk',
  recommendation: 'Recommendation',
  manual_legal_assessment_required: 'Manual legal assessment required',
  confirmed_violation: 'Confirmed violation',
};
export const RESULT_LABEL: Record<string, string> = { passed: 'Passed', failed: 'Failed', not_tested: 'Not tested', inconclusive: 'Inconclusive', not_applicable: 'Not applicable' };

export const STANDING_LABEL: Record<string, string> = {
  verified_requirement: 'Verified authoritative requirement',
  informational_guidance: 'Informational guidance',
  draft_interpretation: 'Draft interpretation',
  unverified_source: 'Unverified source',
  not_in_force: 'Superseded or not in force',
};

export const STAR_SVG = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M12 1.8l2.6 6.9 7.4.4-5.8 4.6 2 7.1L12 16.8 5.8 20.8l2-7.1L2 9.1l7.4-.4z" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M12 5.6l1.6 4.2 4.5.2-3.5 2.8 1.2 4.3L12 14.7l-3.8 2.4 1.2-4.3L5.9 10l4.5-.2z" fill="currentColor"/></svg>';

const STYLE = `
:root{--bg:#141619;--panel:#1c1f24;--line:#2c3037;--text:#e7e9ec;--muted:#a3a9b3;--chrome:#c9ced6;--accent:#d8c690;--pass:#7fd1a1;--fail:#ff8a80;--inc:#f3c969;--nt:#9aa4b2;--na:#939ba7}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header{padding:28px 40px;border-bottom:1px solid var(--line);background:linear-gradient(180deg,#1b1e23,#141619)}
.brand{display:flex;align-items:center;gap:10px;font-size:22px;font-weight:650;letter-spacing:.02em;color:var(--chrome)}.brand svg{color:var(--accent)}
.endorse{color:var(--muted);font-size:13px;margin-top:2px;font-style:italic}
main{padding:24px 40px;max-width:1200px}h2{color:var(--chrome);border-bottom:1px solid var(--line);padding-bottom:6px;margin-top:36px}
table{border-collapse:collapse;width:100%;margin:8px 0}th,td{border:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}th{background:var(--panel);color:var(--chrome);font-weight:600}
.card{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:14px 16px;margin:12px 0}
.pill{display:inline-block;padding:1px 8px;border-radius:999px;font-size:12px;border:1px solid currentColor;margin-right:6px}
.r-passed{color:var(--pass)}.r-failed{color:var(--fail)}.r-inconclusive{color:var(--inc)}.r-not_tested{color:var(--nt)}.r-not_applicable{color:var(--na)}
.c-suspected_violation,.c-confirmed_violation{color:var(--fail)}.c-potential_risk{color:var(--inc)}.c-manual_legal_assessment_required{color:#9ecbff}.c-recommendation{color:var(--muted)}
.muted{color:var(--muted)}a{color:#9ecbff}code{font-size:12px;color:var(--chrome)}.disclaimer{border-left:3px solid var(--accent);padding:8px 12px;background:#1a1c20;color:var(--muted)}
ul{margin:4px 0 4px 18px;padding:0}
@media (max-width:800px){header,main{padding:16px}table{display:block;overflow-x:auto}p,li,h1,h3{overflow-wrap:anywhere}pre{white-space:pre-wrap;overflow-wrap:anywhere}}
`;

export function renderReportHtml(r: Report): string {
  const fam = Object.entries(r.coverage.byFamily);
  const evidenceById = new Map(r.evidence.map((e) => [e.id, e]));
  const findings = r.findings
    .map((f) => `
<div class="card" id="${esc(f.id)}">
  <div><span class="pill c-${esc(f.category)}">${esc(CATEGORY_LABEL[f.category] ?? f.category)}</span><span class="pill">${esc(f.severity)} severity</span><span class="pill">${esc(f.confidence)} confidence</span><span class="pill">${esc(f.reviewState)}</span></div>
  <h3>${esc(f.title)}</h3>
  <p class="muted">${esc(familyTitle(f.family))} · check <code>${esc(f.checkId)}</code> · component ${esc(f.component)} · environment ${esc(f.environment)} · build ${esc(f.build.ref || '—')} ${esc(f.build.commit ? f.build.commit.slice(0, 12) : '')}</p>
  <p><strong>Observed:</strong> ${esc(f.observedBehaviour)}</p>
  <p><strong>Expected:</strong> ${esc(f.expectedRequirement)}</p>
  <p><strong>Why this category:</strong></p><ul>${f.categoryRationale.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
  <p><strong>Requirements (pinned versions) and applicability:</strong></p>
  <table><tr><th>Rule</th><th>Jurisdiction</th><th>Standing</th><th>Source</th><th>Source version and dates</th><th>Applicability</th></tr>
  ${f.requirements.map((q) => `<tr><td><code>${esc(q.ruleId)}</code> v${esc(q.ruleVersion)}<br>${esc(q.title)}</td><td>${esc(q.jurisdiction)}</td><td>${esc(STANDING_LABEL[q.standing ?? ''] ?? 'Not recorded')}<br><span class="muted">${esc(q.sourceCategory)} / ${esc(q.ruleStatus)}; source checked: ${esc((q.sourceVerification ?? 'none').replace('_', ' '))}</span></td><td>${link(q.sourceUrl, q.provision)}<br><span class="muted">${esc([q.sourceTitle, q.sourceAuthority].filter(Boolean).join(' · ') || 'authority not recorded')}</span></td><td>${esc(q.sourceVersion || 'version not recorded')}<br>${esc(q.effectiveDate ? `effective ${q.effectiveDate}` : 'effective date not recorded')}${q.applicationDate ? `<br>applies from ${esc(q.applicationDate)}` : ''}</td><td>${esc(q.applicability)}<ul>${q.applicabilityRationale.slice(0, 6).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></td></tr>`).join('')}
  </table>
  <p><strong>Evidence</strong> (collected ${esc(f.collectedAt)}):</p><ul>${f.evidenceIds.map((id) => `<li><a href="#${esc(id)}">${esc(id)}</a> — ${esc(evidenceById.get(id)?.summary ?? '')}</li>`).join('')}</ul>
  <p><strong>Limitations:</strong></p><ul>${f.limitations.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
  <p><strong>Remediation:</strong></p><ul>${f.remediation.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
  <p><strong>Verification:</strong></p><ul>${f.verificationSteps.map((x) => `<li>${esc(x)}</li>`).join('') || '<li>Re-run the assessment.</li>'}</ul>
  <p class="muted">Owner: ${esc(f.owner || 'unassigned')}</p>
</div>`)
    .join('');

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>The Legislator ★ — ${esc(r.product.name)} — assessment ${esc(r.assessment.id)}</title><style>${STYLE}</style></head>
<body><header><div class="brand">${STAR_SVG}<span>The Legislator ★</span></div><div class="endorse">a Hakmi Capital Group production</div></header>
<main>
<h1>Assessment report — ${esc(r.product.name)}</h1>
<p class="disclaimer">${esc(r.disclaimer)}</p>
<table><tr><th>Organization</th><td>${esc(r.organization)}</td><th>Assessment</th><td><code>${esc(r.assessment.id)}</code> (${esc(r.assessment.status)})</td></tr>
<tr><th>Environment</th><td>${esc(r.assessment.environment)}</td><th>Build</th><td>${esc(r.assessment.build.ref || '—')} <code>${esc(r.assessment.build.commit || '')}</code> ${esc(r.assessment.build.artifact || '')}</td></tr>
<tr><th>Runner</th><td colspan="3">${r.assessment.runner ? `${esc(r.assessment.runner.name)} (${esc(r.assessment.runner.kind)} · ${esc(r.assessment.runner.platform)}/${esc(r.assessment.runner.arch)} · v${esc(r.assessment.runner.version)}${r.assessment.runner.label ? ` · ${esc(r.assessment.runner.label)}` : ''})` : 'not recorded'}</td></tr>
<tr><th>Started</th><td>${esc(r.assessment.startedAt ?? '')}</td><th>Finished</th><td>${esc(r.assessment.finishedAt ?? '')}</td></tr>
<tr><th>Report schema</th><td>${esc(r.schemaVersion)}</td><th>Generated</th><td>${esc(r.generatedAt)} by ${esc(r.generator.name)} ${esc(r.generator.version)}</td></tr></table>

<h2>Coverage</h2>
<p>${esc(r.coverage.statement)}</p>
<table><tr><th>Check family</th><th class="r-passed">Passed</th><th class="r-failed">Failed</th><th class="r-inconclusive">Inconclusive</th><th class="r-not_tested">Not tested</th><th class="r-not_applicable">Not applicable</th><th>Rules applicable / unknown / n.a.</th></tr>
${fam.map(([k, c]) => `<tr><td>${esc(familyTitle(k))}</td><td>${c.passed}</td><td>${c.failed}</td><td>${c.inconclusive}</td><td>${c.not_tested}</td><td>${c.not_applicable}</td><td>${c.rulesApplicable} / ${c.rulesUnknown} / ${c.rulesNotApplicable}</td></tr>`).join('')}
</table>

<h2>Open applicability questions (${r.questions.length})</h2>
${r.questions.length ? `<ul>${r.questions.map((q) => `<li>${esc(q.question)} <span class="muted">(${esc(q.fact)}; affects ${q.raisedBy.length} rule(s))</span></li>`).join('')}</ul>` : '<p class="muted">None.</p>'}

<h2>Findings (${r.findings.length})</h2>
${findings || '<p class="muted">No findings. This does not mean the product is compliant; see coverage and untested items.</p>'}

<h2>Technical observations</h2>
<table><tr><th>Result</th><th>Check</th><th>Family</th><th>Mode / method</th><th>Summary</th></tr>
${r.observations.map((o) => `<tr><td class="r-${esc(o.result)}">${esc(RESULT_LABEL[o.result])}</td><td><code>${esc(o.checkId)}</code><br>${esc(o.title)}</td><td>${esc(familyTitle(o.family))}</td><td>${esc(o.mode)} / ${esc(o.method)}</td><td>${esc(o.summary)}</td></tr>`).join('')}
</table>

<h2>Human review queue (${r.reviewTasks.length})</h2>
${r.reviewTasks.map((t) => `<div class="card"><strong>${esc(t.title)}</strong> <span class="pill">${esc(t.status)}</span><p class="muted">${esc(t.reason)}</p><ul>${t.checklist.map((c) => `<li>${esc(c.prompt)}${c.evidenceHint ? ` <span class="muted">— ${esc(c.evidenceHint)}</span>` : ''}</li>`).join('')}</ul></div>`).join('') || '<p class="muted">None.</p>'}

<h2>Scan summary</h2>
<pre>${esc(JSON.stringify(r.scan, null, 2))}</pre>

<h2>Consequences reference (statutory maxima with conditions — not liability estimates)</h2>
${r.consequencesReference.map((c) => `<div class="card"><code>${esc(c.ruleId)}</code><ul>${c.consequences.map((x) => `<li><strong>${esc(x.type)}</strong>: ${esc(x.description)} ${x.maximum ? `— maximum ${esc((x.maximum as { amount: number | null }).amount ?? '')} ${esc((x.maximum as { currency: string | null }).currency ?? '')} ${esc((x.maximum as { unit: string }).unit)} ${esc((x.maximum as { alternative?: string }).alternative ?? '')}` : ''}<br><span class="muted">Conditions: ${esc(x.conditions)} · ${esc(x.provision ?? '')} · source date ${esc(x.sourceDate ?? 'n/a')} · ${esc(x.verification)}</span> ${link(String(x.sourceUrl), 'source')}</li>`).join('')}</ul></div>`).join('') || '<p class="muted">None.</p>'}

<h2>Pinned rule versions (${r.ruleVersions.length})</h2>
<table><tr><th>Rule</th><th>Version</th><th>Status</th><th>Content hash</th></tr>${r.ruleVersions.map((v) => `<tr><td><code>${esc(v.ruleId)}</code></td><td>${v.version}</td><td>${esc(v.status)}</td><td><code>${esc(v.contentHash.slice(0, 16))}</code></td></tr>`).join('')}</table>

<h2>Evidence appendix (${r.evidence.length})</h2>
${r.evidence.map((e) => `<div class="card" id="${esc(e.id)}"><code>${esc(e.id)}</code> <span class="pill">${esc(e.kind)}</span> <span class="muted">${esc(e.collectedAt)} · ${esc(e.source)} · sha256 ${esc((e.sha256 ?? '').slice(0, 16))} · redactions ${e.redactions}</span><p>${esc(e.summary)}</p><details><summary>Data</summary><pre>${esc(JSON.stringify(e.data, null, 2).slice(0, 20000))}</pre></details></div>`).join('')}
</main></body></html>`;
}
