/**
 * Starts the synthetic fixture sites and S3 emulator on 127.0.0.1 for manual
 * dashboard testing. All content is fictional. Ports: base (default 4100) .. base+4.
 */
import { startFixtureServers } from './sites.ts';

const base = Number(process.env.FIXTURE_PORT ?? 4100);
const fx = await startFixtureServers(base);
console.log(JSON.stringify({ good: fx.good, bad: fx.bad, deep: fx.deep, injection: fx.injection, s3: fx.s3 }, null, 2));
const stop = () => fx.close().then(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
