import type { CheckDefinition } from './types.ts';
import { WEBSITE_CHECKS } from './website.ts';
import { REPOSITORY_CHECKS } from './repository.ts';
import { storageAnonymousAccess } from './storage.ts';
import { MANUAL_CHECKS } from './manual.ts';

export const ALL_CHECKS: CheckDefinition[] = [...WEBSITE_CHECKS, ...REPOSITORY_CHECKS, storageAnonymousAccess, ...MANUAL_CHECKS];
export const CHECKS_BY_ID = new Map(ALL_CHECKS.map((c) => [c.id, c]));

export type { CheckDefinition } from './types.ts';
