import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** AES-256-GCM envelope for secrets at rest. The key never leaves process memory. */
export class SecretBox {
  readonly #key: Buffer;
  constructor(key: Buffer) {
    if (key.length !== 32) throw new Error('Master key must be 32 bytes');
    this.#key = key;
  }
  seal(plaintext: string, aad: string): { ciphertext: string; iv: string; tag: string } {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.#key, iv);
    c.setAAD(Buffer.from(aad));
    const ct = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
    return { ciphertext: ct.toString('base64'), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64') };
  }
  open(box: { ciphertext: string; iv: string; tag: string }, aad: string): string {
    const d = createDecipheriv('aes-256-gcm', this.#key, Buffer.from(box.iv, 'base64'));
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(Buffer.from(box.tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(box.ciphertext, 'base64')), d.final()]).toString('utf8');
  }
}

export function newToken(): string {
  return `lgt_${randomBytes(24).toString('base64url')}`;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function hmacSign(secret: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export type Role = 'owner' | 'admin' | 'auditor' | 'legal_reviewer' | 'viewer';
export const ROLES: Role[] = ['owner', 'admin', 'auditor', 'legal_reviewer', 'viewer'];

export type Permission =
  | 'read'
  | 'runner:manage'
  | 'product:write'
  | 'assessment:run'
  | 'finding:triage'
  | 'finding:legal_review'
  | 'review:complete'
  | 'secrets:manage'
  | 'webhooks:manage'
  | 'audit:read'
  | 'gate:manage'
  | 'evidence:delete'
  | 'members:manage';

const MATRIX: Record<Role, Permission[]> = {
  owner: ['read', 'product:write', 'assessment:run', 'runner:manage', 'finding:triage', 'review:complete', 'secrets:manage', 'webhooks:manage', 'audit:read', 'gate:manage', 'evidence:delete', 'members:manage'],
  admin: ['read', 'product:write', 'assessment:run', 'runner:manage', 'finding:triage', 'review:complete', 'secrets:manage', 'webhooks:manage', 'audit:read', 'gate:manage', 'evidence:delete', 'members:manage'],
  // Auditors may register their own desktop runner to scan local repositories.
  auditor: ['read', 'product:write', 'assessment:run', 'runner:manage', 'finding:triage', 'review:complete'],
  // Legal conclusions are deliberately restricted to the legal_reviewer role (separation of duties).
  legal_reviewer: ['read', 'finding:triage', 'finding:legal_review', 'review:complete', 'audit:read'],
  viewer: ['read'],
};

export function can(role: Role, perm: Permission): boolean {
  return MATRIX[role]?.includes(perm) ?? false;
}

export const PERMISSION_MATRIX = MATRIX;
