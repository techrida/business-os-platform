import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { expect, it } from 'vitest';
import { InvoiceDraftingService } from '../invoice-drafting.service';
import { CreditNoteIssueService } from '../notes/credit-note-issue.service';
import { TimeDraftingService } from './time-drafting.service';

it('B1 the invoices module resolves the time drafting service in both callers', async () => {
  Object.assign(process.env, {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:1/none',
    VALKEY_URL: 'redis://127.0.0.1:1',
    GOTENBERG_URL: 'http://127.0.0.1:1',
    FILES_ROOT: 'time-drafting-boot-test-files',
    OIDC_ISSUER: 'http://127.0.0.1:1',
    OIDC_AUDIENCE: 'time-drafting-boot-test',
    OIDC_CLIENT_ID: 'time-drafting-boot-test-client',
    FIELD_ENC_KEYS: `k1:${randomBytes(32).toString('base64')}`,
  });
  const { AppModule } = await import('../../../app.module');
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  try {
    const timeDrafting = moduleRef.get(TimeDraftingService, { strict: false });
    expect(moduleRef.get(InvoiceDraftingService, { strict: false })).toHaveProperty(
      'timeDrafting',
      timeDrafting,
    );
    expect(moduleRef.get(CreditNoteIssueService, { strict: false })).toHaveProperty(
      'timeDrafting',
      timeDrafting,
    );
  } finally {
    await moduleRef.close();
  }
}, 60_000);
