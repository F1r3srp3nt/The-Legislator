/**
 * Normalized inputs produced by inspectors and connectors. All string content
 * originates from untrusted targets and is treated strictly as data.
 */

export type Completeness = 'complete' | 'budget_exhausted' | 'cancelled' | 'failed' | 'not_run';

export interface LinkRecord {
  href: string;
  text: string;
  inFooter: boolean;
}

export interface ResourceRecord {
  url: string;
  kind: 'script' | 'iframe' | 'img' | 'stylesheet' | 'preconnect' | 'form_action' | 'media' | 'other';
}

export interface FormField {
  name: string;
  type: string;
  autocomplete: string;
  label: string;
  required: boolean;
}

export interface FormRecord {
  action: string;
  method: string;
  fields: FormField[];
}

export interface CookieRecord {
  name: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite: string;
  persistent: boolean;
}

export interface PageRecord {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  depth: number;
  bytes: number;
  fetchedAt: string;
  sha256: string;
  title: string;
  lang: string;
  /** Normalized visible text, size-bounded. */
  text: string;
  links: LinkRecord[];
  resources: ResourceRecord[];
  inlineVendorIds: string[];
  forms: FormRecord[];
  jsonLdTypes: string[];
  reviewMarkers: number;
  setCookies: CookieRecord[];
  injectionSignals: string[];
}

export interface ProbeRecord {
  path: string;
  url: string;
  status: number;
  contentType: string;
  bytes: number;
  /** Recognised signature of sensitive content (e.g. "dotenv", "git-head"), or null. */
  signature: string | null;
  sha256: string;
  fetchedAt: string;
}

export interface WebsiteScan {
  startUrls: string[];
  allowedHosts: string[];
  pages: PageRecord[];
  privacyCandidates: Array<{ url: string; foundOn: string; text: string }>;
  probes: ProbeRecord[];
  completeness: Completeness;
  errors: string[];
  blocked: string[];
  robotsDisallowed: string[];
  bytesFetched: number;
  startedAt: string;
  finishedAt: string;
}

export interface DependencyRecord {
  ecosystem: string;
  name: string;
  manifest: string;
}

export interface SourceHit {
  file: string;
  line: number;
  kind: string;
  excerpt: string;
}

export interface RepoInspection {
  root: string;
  inspectedAt: string;
  commit: string;
  ref: string;
  completeness: Completeness;
  filesInspected: number;
  errors: string[];
  manifests: string[];
  dependencies: DependencyRecord[];
  permissions: Array<{ permission: string; file: string; platform: 'android' | 'ios' }>;
  privacyManifests: string[];
  deletionSignals: SourceHit[];
  retentionSignals: SourceHit[];
  docs: Array<{ file: string; topics: string[] }>;
  injectionSignals: SourceHit[];
}

export interface StorageObjectRecord {
  key: string;
  size: number;
  contentType: string;
  sensitiveReason: string | null;
}

export interface StorageProbe {
  name: string;
  endpoint: string;
  intendedVisibility: 'public' | 'private' | 'unknown';
  expectedPublicContent: string[];
  status: 'ok' | 'error';
  error?: string;
  listing: 'public' | 'denied' | 'not_found' | 'error';
  listingHttpStatus: number;
  objectsSampled: StorageObjectRecord[];
  truncated: boolean;
  protectedKeyResults: Array<{ key: string; httpStatus: number; accessible: boolean }>;
  probedAt: string;
}

/** Results recorded by an authorized human reviewer for a manual check. */
export interface ManualResult {
  checkId: string;
  result: 'passed' | 'failed' | 'inconclusive' | 'not_applicable';
  summary: string;
  reviewer: string;
  recordedAt: string;
  evidenceNote: string;
  answers: Record<string, string>;
}

export interface InspectionInputs {
  website?: WebsiteScan;
  repository?: RepoInspection;
  storage?: StorageProbe[];
  manual?: ManualResult[];
}
