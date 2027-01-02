/**
 * Fetch-based transport shared by the web and mobile adapters. The desktop adapter does not use
 * it: there the main process performs requests so the token never enters the renderer.
 */
import { assertApiPath, type ApiResponse } from '../platform.ts';

export async function httpRequest(base: string, method: string, path: string, body: unknown, headers: Record<string, string>, fetchImpl: typeof fetch = fetch): Promise<ApiResponse> {
  assertApiPath(path);
  const h: Record<string, string> = { ...headers };
  if (body !== undefined) h['content-type'] = 'application/json';
  const r = await fetchImpl(`${base}${path}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined, credentials: 'omit', redirect: 'error' });
  const isJson = (r.headers.get('content-type') ?? '').includes('json');
  const text = await r.text();
  let data: unknown = text;
  if (isJson && text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { status: r.status, data };
}
