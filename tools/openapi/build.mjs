#!/usr/bin/env node
// Writes or checks docs/openapi.json, the OpenAPI document of the public API (X-S10).
//
//   pnpm --filter @bos/contracts build && node tools/openapi/build.mjs           writes the file
//   pnpm --filter @bos/contracts build && node tools/openapi/build.mjs --check   exits 1 when the file differs
//
// It imports the BUILT contracts package (packages/contracts/dist): the source imports `.js` names of `.ts`
// files, which plain node cannot load. Exit codes: 0 ok, 1 the file differs, 2 usage or contracts not built.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--check')) {
  console.error('openapi: usage: node tools/openapi/build.mjs [--check]');
  process.exit(2);
}

const dist = join(root, 'packages/contracts/dist/index.js');
if (!existsSync(dist)) {
  console.error('openapi: build @bos/contracts first: pnpm --filter @bos/contracts build');
  process.exit(2);
}

const { openApiDocumentText } = await import(pathToFileURL(dist).href);
const text = openApiDocumentText();
const target = join(root, 'docs/openapi.json');

if (args[0] === '--check') {
  const current = existsSync(target) ? readFileSync(target, 'utf8') : null;
  if (current === text) {
    console.log('openapi: docs/openapi.json is up to date');
    process.exit(0);
  }
  console.error(
    'openapi: docs/openapi.json is out of date: run pnpm --filter @bos/contracts build && node tools/openapi/build.mjs',
  );
  process.exit(1);
}

writeFileSync(target, text);
console.log('openapi: wrote docs/openapi.json');
process.exit(0);
