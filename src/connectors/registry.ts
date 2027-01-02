/**
 * Connector registry. Every adapter declares its status honestly. Only
 * `implemented` connectors can produce observations; anything else yields
 * "Not tested".
 */
export interface ConnectorDescriptor {
  id: string;
  title: string;
  mode: 'website' | 'repository' | 'native_static' | 'native_simulator' | 'native_device' | 'backend' | 'behavioural' | 'integration';
  status: 'implemented' | 'planned';
  access: string;
  families: string[];
  notes: string;
}

export const CONNECTORS: ConnectorDescriptor[] = [
  { id: 'website.static-crawler', title: 'Bounded website crawler (static HTML)', mode: 'website', status: 'implemented', access: 'Anonymous HTTP GET within explicit host scope', families: ['F01', 'F02', 'F03', 'F04', 'F06', 'F07', 'F08', 'F09'], notes: 'Scripts are not executed; runtime network traffic is not observed.' },
  { id: 'repository.static', title: 'Repository static inspection (local path)', mode: 'repository', status: 'implemented', access: 'Read-only filesystem access under allow-listed roots', families: ['F02', 'F03', 'F04', 'F05'], notes: 'Manifests, dependencies, mobile permissions, deletion/retention signals. No code execution.' },
  { id: 'native.manifest-static', title: 'Native app manifest analysis (from repository)', mode: 'native_static', status: 'implemented', access: 'AndroidManifest.xml / Info.plist / PrivacyInfo.xcprivacy in source', families: ['F02'], notes: 'Static only — not simulator or device testing.' },
  { id: 'storage.s3-anonymous', title: 'S3-compatible anonymous exposure probe', mode: 'backend', status: 'implemented', access: 'Unauthenticated ListObjectsV2 + HEAD on owner-designated keys', families: ['F06'], notes: 'Compares anonymous access with declared intended visibility. Never downloads object bodies.' },
  { id: 'website.browser-runner', title: 'Sandboxed browser runner (runtime traffic, cookies, screenshots)', mode: 'website', status: 'planned', access: 'Isolated headless browser with egress proxy enforcing scope', families: ['F02', 'F03', 'F04', 'F08', 'F09'], notes: 'Planned for M2; enables redacted screenshots and observed (not just declared) destinations.' },
  { id: 'repository.git-clone', title: 'Remote repository clone (read-only token)', mode: 'repository', status: 'planned', access: 'Scoped read-only deploy token', families: ['F02', 'F04', 'F05'], notes: '' },
  { id: 'native.artifact', title: 'IPA/APK/AAB artifact analysis', mode: 'native_static', status: 'planned', access: 'Uploaded artifact in sandbox', families: ['F02', 'F04'], notes: '' },
  { id: 'native.simulator', title: 'iOS simulator / Android emulator runner', mode: 'native_simulator', status: 'planned', access: 'Dedicated macOS/Linux runner', families: ['F02', 'F03', 'F08', 'F09'], notes: 'Results labelled as simulator testing.' },
  { id: 'native.device', title: 'Physical device runner', mode: 'native_device', status: 'planned', access: 'Device farm', families: ['F02', 'F08', 'F09'], notes: 'Results labelled as physical-device testing.' },
  { id: 'storage.s3-authenticated', title: 'S3 bucket policy / public-access-block reader', mode: 'backend', status: 'planned', access: 'Scoped read-only IAM role', families: ['F06'], notes: '' },
  { id: 'database.readonly', title: 'Database read-only deletion verifier', mode: 'backend', status: 'planned', access: 'Read-only role, count queries only', families: ['F05'], notes: '' },
  { id: 'identity.provider', title: 'Identity provider connector', mode: 'backend', status: 'planned', access: 'Read-only admin API scope', families: ['F05'], notes: '' },
  { id: 'billing.stripe', title: 'Stripe test-mode subscription connector', mode: 'behavioural', status: 'planned', access: 'Restricted test-mode key', families: ['F08', 'F09'], notes: 'Uses test clocks for trial conversion and reminders.' },
  { id: 'billing.app-store', title: 'App Store / Google Play subscription status', mode: 'behavioural', status: 'planned', access: 'Read-only API keys', families: ['F08', 'F09'], notes: 'Platform-managed subscriptions are cancelled via the platform.' },
  { id: 'ai.chat-endpoint', title: 'AI chatbot scenario runner', mode: 'behavioural', status: 'planned', access: 'Designated test endpoint', families: ['F03', 'F10'], notes: 'Synthetic scenarios with repeated runs; ambiguous results routed to human review.' },
  { id: 'hcg.connect', title: 'HCG Connect / central authorization', mode: 'integration', status: 'planned', access: 'Pending verified contract', families: [], notes: 'See docs/integrations/HCG.md' },
  { id: 'hcg.release', title: 'HCG Executable Maker / Store release gate', mode: 'integration', status: 'planned', access: 'Pending verified contract', families: [], notes: 'Release gate API is implemented locally; HCG callers planned.' },
];
