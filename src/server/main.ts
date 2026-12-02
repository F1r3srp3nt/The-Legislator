import { loadConfig } from './config.ts';
import { createApp, seedDevelopment } from './app.ts';

const config = loadConfig();
const app = createApp(config);
if (config.authMode === 'local-dev') {
  seedDevelopment(app.service);
  console.log('[legislator] local-dev authentication enabled (seeded users: admin@, auditor@, legal@, viewer@hcg.local; owner@other.local)');
}
const sync = app.service.syncRulePacks(config.rulePacksDir, 'system');
if (sync.errors.length) {
  console.error('[legislator] rule packs invalid; registry unchanged:\n' + sync.errors.join('\n'));
} else if (sync.bootstrap) {
  console.log(`[legislator] rule registry bootstrapped with ${sync.changes} rules`);
} else if (sync.proposalId) {
  console.log(`[legislator] rule pack changes detected → proposal ${sync.proposalId} awaiting review (not activated)`);
}
const retention = setInterval(() => app.service.runRetention(), 6 * 3600_000);
retention.unref();
app.server.listen(config.port, config.host, () => {
  console.log(`[legislator] The Legislator ★ listening on http://${config.host}:${config.port} (${config.env})`);
});
const stop = async () => {
  console.log('[legislator] shutting down');
  await app.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
