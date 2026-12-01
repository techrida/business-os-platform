// ProjectsModule's DI graph (P5-U3). The module is not mounted in AppModule yet (Wire PR 1), so this compiles the
// real AppModule next to it, as render-nudge.boot.test.ts does: no init(), no connection, the URLs point at a closed
// port. It proves the three services and controllers resolve, the optional dependencies the lifecycle service needs
// at run time (the approvals engine for a cancellation request, notify for bell notices) are given, the routes carry
// a permission marker, and the start hook registers both approval subjects in the one registry act() reads.
import 'reflect-metadata';

import { randomBytes } from 'node:crypto';

import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { findUnmarkedRoutes } from '../../platform/authz/route-policy.check';
import { NotifyService } from '../../platform/notify/notify.service';
import { ApprovalsService } from '../approvals/requests.service';
import { BudgetsController } from './budgets.controller';
import { BudgetsService } from './budgets.service';
import { HandoversController } from './handovers.controller';
import { HandoversService } from './handovers.service';
import { ProjectBudgetSubject } from './project-budget.subject';
import { ProjectCancellationSubject } from './project-cancellation.subject';
import { ProjectsController } from './projects.controller';
import { ProjectsModule } from './projects.module';
import { ProjectsLifecycleService } from './projects-lifecycle.service';

describe('ProjectsModule (DI graph next to the real AppModule)', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    // ConfigModule.forRoot() reads process.env when app.module is evaluated, so set it first.
    Object.assign(process.env, {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:1/none',
      VALKEY_URL: 'redis://127.0.0.1:1',
      OIDC_ISSUER: 'http://127.0.0.1:1',
      OIDC_AUDIENCE: 'projects-module-boot',
      OIDC_CLIENT_ID: 'projects-module-client',
      // CryptoModule (vendor bank accounts) throws at boot without a keyring.
      FIELD_ENC_KEYS: 'k1:' + randomBytes(32).toString('base64'),
    });
    const { AppModule } = await import('../../app.module');
    moduleRef = await Test.createTestingModule({ imports: [AppModule, ProjectsModule] }).compile();
  }, 60_000);

  afterAll(async () => {
    await moduleRef?.close();
  });

  it('resolves the three services and the three controllers', () => {
    expect(moduleRef.get(ProjectsLifecycleService, { strict: false })).toBeInstanceOf(
      ProjectsLifecycleService,
    );
    expect(moduleRef.get(HandoversService, { strict: false })).toBeInstanceOf(HandoversService);
    expect(moduleRef.get(BudgetsService, { strict: false })).toBeInstanceOf(BudgetsService);
    expect(moduleRef.get(HandoversController, { strict: false })).toBeInstanceOf(
      HandoversController,
    );
    expect(moduleRef.get(ProjectsController, { strict: false })).toBeInstanceOf(ProjectsController);
    expect(moduleRef.get(BudgetsController, { strict: false })).toBeInstanceOf(BudgetsController);
  });

  it('gives the lifecycle service its optional approvals engine and notify, and shares one lifecycle', () => {
    const lifecycle = moduleRef.get(ProjectsLifecycleService, { strict: false });
    const deps = lifecycle as unknown as { approvals?: unknown; notify?: unknown };
    expect(deps.approvals).toBe(moduleRef.get(ApprovalsService, { strict: false }));
    expect(deps.notify).toBeInstanceOf(NotifyService);
    const handovers = moduleRef.get(HandoversService, { strict: false });
    expect((handovers as unknown as { lifecycle: unknown }).lifecycle).toBe(lifecycle);
  });

  it('has no route without a permission marker, its own controllers included', () => {
    expect(findUnmarkedRoutes(moduleRef)).toEqual([]);
  });

  it('registers the project_budget and project_cancellation subjects on start', () => {
    // onModuleInit is not run by compile(): run it as Nest would.
    moduleRef.get(ProjectsModule, { strict: false }).onModuleInit();
    const approvals = moduleRef.get(ApprovalsService, { strict: false });
    const subjectOf = (type: string) =>
      (approvals as unknown as { subjectOf(t: string): unknown }).subjectOf(type);
    expect(subjectOf('project_budget')).toBeInstanceOf(ProjectBudgetSubject);
    expect(subjectOf('project_cancellation')).toBeInstanceOf(ProjectCancellationSubject);
  });
});
