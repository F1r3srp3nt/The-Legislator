/**
 * Retrieves official legal texts. Only https on a fixed list of official hosts is contacted, redirects
 * included, and only public documents are requested. A failure is reported as "unavailable"; no text is
 * ever filled in from memory or from another site.
 */
import * as cheerio from 'cheerio';
import type { AnyNode, Element } from 'domhandler';
import { sha256 } from '../core/util.ts';
import { SourceSnapshot, type RelatedAct, type ResearchSource } from '../core/research/schema.ts';

export const OFFICIAL_HOSTS = ['publications.europa.eu', 'eur-lex.europa.eu', 'data.europa.eu', 'lovdata.no'];
const MAX_BYTES = 30_000_000;
const AGENT = 'TheLegislator/0.1 (legal text retrieval)';

export class SourceUnavailable extends Error {}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

function officialUrl(raw: string, base?: string): URL {
  const u = new URL(raw, base);
  // The Publications Office redirects to http addresses that are also served over https.
  if (u.protocol === 'http:') u.protocol = 'https:';
  if (u.protocol !== 'https:' || u.username || u.password || u.port || !OFFICIAL_HOSTS.includes(u.hostname)) throw new SourceUnavailable(`Refused: ${u.hostname} is not an approved official host`);
  return u;
}

export async function fetchOfficial(raw: string, headers: Record<string, string>, doFetch: Fetch = fetch): Promise<{ body: Buffer; url: string; type: string }> {
  let url = officialUrl(raw);
  for (let hop = 0; hop < 6; hop++) {
    let res: Response;
    try {
      res = await doFetch(url.toString(), { redirect: 'manual', headers: { 'user-agent': AGENT, ...headers }, signal: AbortSignal.timeout(60_000) });
    } catch (e) {
      throw new SourceUnavailable(`${url.hostname}: ${(e as Error).message}`);
    }
    const next = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && next) {
      url = officialUrl(next, url.toString());
      continue;
    }
    // EUR-Lex answers 202 with a browser check instead of the document.
    if (res.status !== 200) throw new SourceUnavailable(`${url.hostname}: HTTP ${res.status}`);
    const body = Buffer.from(await res.arrayBuffer());
    if (!body.length || body.length > MAX_BYTES) throw new SourceUnavailable(`${url.hostname}: unusable response of ${body.length} bytes`);
    return { body, url: url.toString(), type: res.headers.get('content-type') ?? '' };
  }
  throw new SourceUnavailable(`${url.hostname}: too many redirects`);
}

const BLOCK = new Set(['p', 'div', 'tr', 'li', 'table', 'article', 'section', 'h1', 'h2', 'h3', 'h4', 'h5', 'br']);

/** Visible text with one line per block, so paragraphs and points stay apart. */
function textOf(nodes: AnyNode[]): string {
  let out = '';
  const visit = (n: AnyNode) => {
    if (n.type === 'text') out += n.data.replace(/\s+/g, ' ');
    else if (n.type === 'tag') {
      const block = BLOCK.has((n as Element).name);
      if (block) out += '\n';
      (n as Element).children.forEach(visit);
      if (block) out += '\n';
      else if ((n as Element).name === 'td') out += ' ';
    }
  };
  nodes.forEach(visit);
  // ▼M1 ►C2 ◄ mark amendments in consolidated texts; they are not part of the wording.
  return out.replace(/[▼►]\s?[A-Z]+\d*|◄/g, '').replace(/[ \u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{2,}/g, '\n').trim();
}

/** "Art. 14" → art_14, "Annex I" → anx_I, "Recital 15" → rct_15: the identifiers used in Official Journal XHTML. */
function officialJournalId(ref: string): string | null {
  const m = ref.match(/^(Art\.|Annex|Recital) ([0-9]+[a-z]?|[IVXLC]+)$/);
  return m && `${{ 'Art.': 'art', Annex: 'anx', Recital: 'rct' }[m[1]]}_${m[2]}`;
}

type Found = { heading: string; text: string } | null;

/** Lovdata marks each section with an id, e.g. "§ 3-15" → PARAGRAF_3-15. Navigation links are left out. */
function findProvision($: cheerio.CheerioAPI, ref: string): Found {
  const section = ref.match(/^§ (\d+(?:-\d+)?[a-z]?)$/);
  const id = section ? `PARAGRAF_${section[1]}` : officialJournalId(ref);
  const el = id ? $(`[id="${id}"]`).first() : $();
  if (!el.length) return null;
  if (section) el.find('.share-paragraf, .documentPart_scrollMargin').remove();
  const text = textOf(el.toArray());
  return text ? { heading: text.split('\n').slice(0, 2).join(' — ').slice(0, 200), text } : null;
}

/**
 * Commission notices have numbered points but no ids. The points are the longest run of lines that
 * count 1, 2, 3 …, starting as late as possible. That leaves out the table of contents and numbered lists.
 */
function numberedPoints($: cheerio.CheerioAPI): Map<number, string> {
  const lines = textOf($('body').toArray()).split('\n');
  let best: number[] = [];
  lines.forEach((l, start) => {
    if (l !== '1.') return;
    const run = [start];
    for (let i = start + 1; i < lines.length; i++) if (lines[i] === `${run.length + 1}.`) run.push(i);
    if (run.length >= best.length) best = run;
  });
  return new Map(best.map((at, n) => [n + 1, lines.slice(at, best[n + 1] ?? at + 2).join('\n')]));
}

export function parseProvisions(html: string, refs: string[]): { provisions: SourceSnapshot['provisions']; missing: string[] } {
  const $ = cheerio.load(html);
  const provisions: SourceSnapshot['provisions'] = [];
  const missing: string[] = [];
  const points = refs.some((r) => r.startsWith('Point ')) ? numberedPoints($) : null;
  for (const ref of refs) {
    const point = points?.get(Number(ref.match(/^Point (\d+)$/)?.[1]));
    const p: Found = point ? { heading: ref, text: point } : findProvision($, ref);
    if (p) provisions.push({ ref, heading: p.heading, text: p.text, sha256: sha256(p.text) });
    else missing.push(ref);
  }
  return { provisions, missing };
}

const CDM = 'http://publications.europa.eu/ontology/cdm#';

/** CELEX of the act itself: a consolidated version 02024R1689-20260727 belongs to 32024R1689. */
export const baseAct = (celex: string) => celex.replace(/^0(\d{4}[A-Z]{1,2}\d{4})-\d{8}$/, '3$1');

/** Asks the EU Publications Office which acts amend, correct or consolidate this one, and in which languages. */
export async function relatedActs(identifier: string, doFetch?: Fetch): Promise<RelatedAct[]> {
  const celex = baseAct(identifier);
  if (!/^[35]\d{4}[A-Z]{1,2}\d{4,5}$/.test(celex)) throw new SourceUnavailable(`No EU register entry for ${identifier}`);
  const query = `PREFIX cdm: <${CDM}> PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
SELECT ?celex ?rel ?date (GROUP_CONCAT(DISTINCT ?l;separator=",") AS ?langs) (SAMPLE(?en) AS ?title) WHERE {
  ?act cdm:resource_legal_id_celex "${celex}"^^xsd:string .
  { ?other cdm:resource_legal_amends_resource_legal ?act . BIND("amends" AS ?rel) }
  UNION { ?other cdm:resource_legal_corrects_resource_legal ?act . BIND("corrects" AS ?rel) }
  UNION { ?other cdm:act_consolidated_consolidates_resource_legal ?act . BIND("consolidates" AS ?rel) }
  UNION { ?other cdm:resource_legal_proposes_to_amend_resource_legal ?act . BIND("proposes_to_amend" AS ?rel) }
  ?other cdm:resource_legal_id_celex ?celex . OPTIONAL { ?other cdm:work_date_document ?date }
  OPTIONAL { ?e cdm:expression_belongs_to_work ?other ; cdm:expression_uses_language ?lg . BIND(STRAFTER(STR(?lg), "/language/") AS ?l)
    OPTIONAL { ?e cdm:expression_title ?t . FILTER(CONTAINS(STR(?lg), "ENG")) } BIND(STR(?t) AS ?en) }
} GROUP BY ?celex ?rel ?date ORDER BY ?rel ?celex LIMIT 200`;
  const { body } = await fetchOfficial(`https://publications.europa.eu/webapi/rdf/sparql?query=${encodeURIComponent(query)}&format=${encodeURIComponent('application/sparql-results+json')}`, { accept: 'application/sparql-results+json' }, doFetch);
  let rows: Array<Record<string, { value: string }>>;
  try {
    rows = JSON.parse(body.toString('utf8')).results.bindings;
  } catch {
    throw new SourceUnavailable('publications.europa.eu: the register answered in an unexpected form');
  }
  return rows
    .map((r) => ({
      identifier: r.celex.value,
      relation: r.rel.value as RelatedAct['relation'],
      title: (r.title?.value ?? '').slice(0, 400),
      languages: (r.langs?.value ?? '').toLowerCase().split(',').filter(Boolean),
      ...(r.date ? { date: r.date.value.slice(0, 10) } : {}),
    }))
    // The register also lists consolidated versions of other acts that this one changed.
    .filter((r) => r.relation !== 'consolidates' || baseAct(r.identifier) === celex);
}

export interface RetrievalResult {
  snapshot: SourceSnapshot;
  missing: string[];
  warnings: string[];
}

/** `previous` is used to report provisions whose wording changed. */
export async function retrieveSource(source: ResearchSource, previous: SourceSnapshot | null, doFetch?: Fetch): Promise<RetrievalResult> {
  const doc = await fetchOfficial(source.retrievalUrl, { accept: 'application/xhtml+xml, text/html;q=0.9', 'accept-language': source.language }, doFetch);
  const { provisions, missing } = parseProvisions(doc.body.toString('utf8'), source.provisions);
  if (!provisions.length) throw new SourceUnavailable(`${source.id}: none of the expected provisions were found in the document`);
  const warnings: string[] = [];
  const currency: SourceSnapshot['currency'] = { checkedAt: null, method: 'not checked', related: previous?.currency.related ?? [] };
  const contentSha256 = sha256(doc.body);
  if (source.kind !== 'national_law') {
    try {
      currency.related = await relatedActs(source.identifier, doFetch);
      currency.checkedAt = new Date().toISOString();
      currency.method = 'EU Publications Office register (SPARQL)';
    } catch (e) {
      warnings.push(`Amendments not checked: ${(e as Error).message}`);
    }
  } else {
    // A national consolidated text carries its own amendments, so reading it is the check.
    currency.checkedAt = new Date().toISOString();
    currency.method = 'Consolidated text published by the national register';
  }
  for (const p of provisions) {
    const before = previous?.provisions.find((x) => x.ref === p.ref);
    if (before && before.sha256 !== p.sha256) warnings.push(`${source.id} ${p.ref} changed since ${previous!.retrievedAt.slice(0, 10)}. Research based on it must be reviewed.`);
  }
  return {
    snapshot: SourceSnapshot.parse({ schemaVersion: 'legislator.source-snapshot/v1', sourceId: source.id, identifier: source.identifier, url: doc.url, retrievedAt: new Date().toISOString(), contentSha256, bytes: doc.body.length, language: source.language, versionLabel: `${source.identifier.startsWith('0') ? `Consolidated version of ${source.identifier.slice(-8)}` : source.kind === 'national_law' ? 'Consolidated text' : 'Official Journal text'}, retrieved ${new Date().toISOString().slice(0, 10)}`, provisions, currency }),
    missing,
    warnings,
  };
}
