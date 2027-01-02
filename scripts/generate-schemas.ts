import { writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { jsonSchemas } from '../src/core/schemas/export.ts';

const dir = resolve(import.meta.dirname, '../schemas');
mkdirSync(dir, { recursive: true });
for (const [name, schema] of Object.entries(jsonSchemas())) {
  writeFileSync(join(dir, `${name}.json`), JSON.stringify(schema, null, 2) + '\n');
  console.log(`schemas/${name}.json`);
}
