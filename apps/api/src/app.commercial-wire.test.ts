import 'reflect-metadata';

import { randomBytes } from 'node:crypto';

import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CommentsModule } from './modules/comments/comments.module';
import { ContractApprovalService } from './modules/contracts/approval/contract-approval.service';
import { CONTRACT_APPROVAL } from './modules/contracts/contract-approval.port';
import { ContractsModule } from './modules/contracts/contracts.module';
import { DocumentTemplatesModule } from './modules/document-templates/document-templates.module';
import { ReportsModule } from './modules/reports/reports.module';
import { SearchModule } from './modules/search/search.module';

// C00 creates the Commercial lane's HTTP modules empty and lists them in AppModule, so the units that fill them
// add no line to app.module.ts. This compiles the real graph (as app.lost-wiring.test.ts does: no init(), no
// connection, the URLs point at a closed port) and asks for each module.
describe('AppModule: the Commercial modules are wired', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    Object.assign(process.env, {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:1/none',
      VALKEY_URL: 'redis://127.0.0.1:1',
      GOTENBERG_URL: 'http://127.0.0.1:1',
      FILES_ROOT: 'commercial-wire-test-files',
      OIDC_ISSUER: 'http://127.0.0.1:1',
      OIDC_AUDIENCE: 'commercial-wire-test',
      OIDC_CLIENT_ID: 'commercial-wire-test-client',
      FIELD_ENC_KEYS: `k1:${randomBytes(32).toString('base64')}`,
    });
    const { AppModule } = await import('./app.module');
    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  }, 60_000);

  afterAll(async () => {
    await moduleRef?.close();
  });

  it('AppModule imports the five Commercial modules', () => {
    for (const commercialModule of [
      CommentsModule,
      ReportsModule,
      SearchModule,
      DocumentTemplatesModule,
      ContractsModule,
    ]) {
      expect(
        moduleRef.get(commercialModule, { strict: false }),
        commercialModule.name,
      ).toBeInstanceOf(commercialModule);
    }
  });

  it('W1 binds the contract approval port', () => {
    expect(moduleRef.get(CONTRACT_APPROVAL, { strict: false })).toBeInstanceOf(
      ContractApprovalService,
    );
  });
});
