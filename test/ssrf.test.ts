/** SSRF, scope and redirect protection for scanning and webhook delivery. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { isPrivateAddress, safeFetch, validateUrl, ScopeError } from '../src/scanner/safe-fetch.ts';

let server: http.Server;
let base = '';
before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/to-metadata') return void res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' }).end();
    if (req.url === '/to-other-host') return void res.writeHead(302, { location: 'http://evil.example/' }).end();
    if (req.url === '/to-file') return void res.writeHead(302, { location: 'file:///etc/passwd' }).end();
    if (req.url === '/loop') return void res.writeHead(302, { location: '/loop' }).end();
    if (req.url === '/big') return void res.writeHead(200, { 'content-type': 'text/plain' }).end('x'.repeat(100_000));
    res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => new Promise<void>((r) => server.close(() => r())));

const opts = { maxBytes: 10_000, timeoutMs: 3000 };
const rejects = async (p: Promise<unknown>, code: string) => {
  await assert.rejects(p, (e: unknown) => e instanceof ScopeError && e.code === code);
};

test('private, loopback, link-local, CGNAT and mapped addresses are classified as private', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fe80::1', 'fc00::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1']) assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) assert.equal(isPrivateAddress(ip), false, ip);
});

test('URL validation refuses non-HTTP schemes, embedded credentials and out-of-scope hosts', () => {
  const scope = { allowedHosts: ['example.com'], allowPrivateNetwork: false };
  assert.throws(() => validateUrl('file:///etc/passwd', scope), /Scheme/);
  assert.throws(() => validateUrl('https://user:pw@example.com/', scope), /Credentials/);
  assert.throws(() => validateUrl('https://other.com/', scope), /not in scope/);
  assert.throws(() => validateUrl('https://example.com.evil.net/', scope), /not in scope/);
  assert.ok(validateUrl('https://example.com/x', scope));
});

test('private targets are blocked unless the scope explicitly allows them', async () => {
  await rejects(safeFetch(`${base}/`, { allowedHosts: ['127.0.0.1'], allowPrivateNetwork: false }, opts), 'private_address');
  await rejects(safeFetch(`http://localhost:${new URL(base).port}/`, { allowedHosts: ['localhost'], allowPrivateNetwork: false }, opts), 'private_address');
  const ok = await safeFetch(`${base}/`, { allowedHosts: ['127.0.0.1'], allowPrivateNetwork: true }, opts);
  assert.equal(ok.status, 200);
});

test('redirects are re-validated: other hosts, metadata IPs and non-HTTP schemes are refused', async () => {
  const scope = { allowedHosts: ['127.0.0.1'], allowPrivateNetwork: true };
  await rejects(safeFetch(`${base}/to-other-host`, scope, opts), 'out_of_scope');
  await rejects(safeFetch(`${base}/to-metadata`, scope, opts), 'out_of_scope');
  await rejects(safeFetch(`${base}/to-file`, scope, opts), 'scheme');
  await assert.rejects(safeFetch(`${base}/loop`, scope, { ...opts, maxRedirects: 3 }));
});

test('response bodies are capped and requests are cancellable', async () => {
  const scope = { allowedHosts: ['127.0.0.1'], allowPrivateNetwork: true };
  const r = await safeFetch(`${base}/big`, scope, { ...opts, maxBytes: 1000 });
  assert.ok(r.body.length <= 1000);
  assert.equal(r.truncated, true);
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(safeFetch(`${base}/`, scope, { ...opts, signal: ac.signal }));
});
