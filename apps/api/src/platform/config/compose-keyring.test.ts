import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// The worker opens sealed settings (the alerts webhook) with the field-encryption keyring, and both processes read the
// global alerts webhook (R-65). A container sees only what compose passes, and the release bundle refuses a compose
// key that .env.example does not list.
const read = (path: string): string =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const compose = read('../../../../../infra/compose/compose.yaml');
const envExample = read('../../../../../.env.example');

/** The service block of `name`: from its two-space header to the next one. */
function serviceBlock(name: string): string {
  const lines = compose.split(/\r?\n/);
  const start = lines.findIndex((line) => line === `  ${name}:`);
  expect(start, `service ${name}`).toBeGreaterThanOrEqual(0);
  const end = lines.findIndex((line, i) => i > start && /^ {2}[A-Za-z0-9_-]+:\s*$/.test(line));
  return lines.slice(start, end === -1 ? undefined : end).join('\n');
}

describe('compose passes the keyring and the alerts webhook', () => {
  it('compose passes the keyring to the api and to the worker', () => {
    for (const service of ['api', 'worker']) {
      const block = serviceBlock(service);
      expect(block).toContain('FIELD_ENC_KEYS: ${FIELD_ENC_KEYS:?');
      expect(block).toContain(
        'BOS_ALERTS_DISCORD_WEBHOOK_URL: ${BOS_ALERTS_DISCORD_WEBHOOK_URL:-}',
      );
    }
    expect(envExample.split(/\r?\n/)).toContain('BOS_ALERTS_DISCORD_WEBHOOK_URL=');
  });
});
