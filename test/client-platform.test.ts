/** Client platform helpers shared by the web, desktop and mobile adapters. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeServerUrl, assertApiPath } from '../src/client/platform.ts';

test('server URLs: https required except loopback/emulator development hosts', () => {
  assert.equal(normalizeServerUrl(' https://legislator.example/some/path '), 'https://legislator.example');
  assert.equal(normalizeServerUrl('http://127.0.0.1:8080'), 'http://127.0.0.1:8080');
  assert.equal(normalizeServerUrl('http://10.0.2.2:8080'), 'http://10.0.2.2:8080');
  assert.throws(() => normalizeServerUrl('http://legislator.example'), /https/);
  assert.throws(() => normalizeServerUrl('ftp://legislator.example'), /https/);
  assert.throws(() => normalizeServerUrl('https://user:pw@legislator.example'), /Credentials/);
  assert.throws(() => normalizeServerUrl('javascript:alert(1)'));
});

test('API paths: relative only, no scheme, host or traversal', () => {
  assertApiPath('/api/v1/products');
  assertApiPath('/api/v1/assessments?productId=prd_1');
  for (const bad of ['https://evil.example/api', '//evil.example/api', '/api/v1/../../etc/passwd', 'api/v1/x', '/api/v1/x\nHost: y']) assert.throws(() => assertApiPath(bad), bad);
});
