// Run after building @bos/api and its workspace dependencies. Vitest's ESM
// transform can hide eager class reads in SWC's production CommonJS output.
require('reflect-metadata');

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { test } = require('node:test');
const { Test } = require('@nestjs/testing');

test('compiled API imports and resolves the circular service dependencies', async () => {
  Object.assign(process.env, {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:1/none',
    VALKEY_URL: 'redis://127.0.0.1:1',
    GOTENBERG_URL: 'http://127.0.0.1:1',
    FILES_ROOT: 'compiled-app-boot-test-files',
    OIDC_ISSUER: 'http://127.0.0.1:1',
    OIDC_AUDIENCE: 'compiled-app-boot-test',
    OIDC_CLIENT_ID: 'compiled-app-boot-test-client',
    FIELD_ENC_KEYS: `k1:${randomBytes(32).toString('base64')}`,
  });
  // Import the real root first, without preloading either side of a cycle.
  const { AppModule } = require('../../dist/app.module.js');
  const { GlAccountsService } = require('../../dist/modules/gl/accounts/gl-accounts.service.js');
  const {
    GlAccountMapService,
  } = require('../../dist/modules/gl/accounts/gl-account-map.service.js');
  const {
    GlConfigChangesService,
  } = require('../../dist/modules/gl/accounts/gl-config-changes.service.js');
  const {
    InvoiceDraftingService,
  } = require('../../dist/modules/invoices/invoice-drafting.service.js');
  const {
    TimeDraftingService,
  } = require('../../dist/modules/invoices/time-drafting/time-drafting.service.js');

  // compile() does not run lifecycle hooks, start listeners, or connect to services.
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  try {
    const accounts = moduleRef.get(GlAccountsService);
    const map = moduleRef.get(GlAccountMapService);
    const changes = moduleRef.get(GlConfigChangesService);
    assert.equal(accounts.changes, changes);
    assert.equal(accounts.map, map);
    assert.equal(map.changes, changes);
    assert.equal(changes.accounts, accounts);
    assert.equal(changes.map, map);

    const drafting = moduleRef.get(InvoiceDraftingService);
    const time = moduleRef.get(TimeDraftingService);
    assert.equal(drafting.timeDrafting, time);
    assert.equal(time.drafting, drafting);
  } finally {
    await moduleRef.close();
  }
});
