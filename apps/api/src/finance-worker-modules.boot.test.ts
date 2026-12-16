import 'reflect-metadata';

import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BankStatementWorkerModule } from './modules/bank/statements/bank-statement.worker.module';
import { GlRebuildWorkerModule } from './modules/gl/books/gl-rebuild.worker.module';
import { FinanceRemindersWorkerModule } from './modules/gl/close/finance-reminders.worker.module';
import { GlPostWorkerModule } from './modules/gl/engine/gl-post.worker.module';
import { PayslipRenderWorkerModule } from './modules/payroll/payslips/payslip-render.worker.module';
import { PayrollWorkerModule } from './modules/payroll/runs/payroll.worker.module';

// The 6 Finance worker modules (F00) are empty until each Finance unit fills its own; this compiles the real
// WorkerModule (as worker.module.boot.test.ts does: no init(), no connection) and asks for each.
const FINANCE_WORKER_MODULES: readonly (readonly [string, new (...args: never[]) => object])[] = [
  ['GlPostWorkerModule', GlPostWorkerModule],
  ['GlRebuildWorkerModule', GlRebuildWorkerModule],
  ['FinanceRemindersWorkerModule', FinanceRemindersWorkerModule],
  ['BankStatementWorkerModule', BankStatementWorkerModule],
  ['PayrollWorkerModule', PayrollWorkerModule],
  ['PayslipRenderWorkerModule', PayslipRenderWorkerModule],
];

describe('WorkerModule: the Finance worker modules are listed', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    // ConfigModule.forRoot() reads process.env when worker.module is evaluated, so set it first.
    Object.assign(process.env, {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:1/none',
      VALKEY_URL: 'redis://127.0.0.1:1',
      GOTENBERG_URL: 'http://127.0.0.1:1',
      FILES_ROOT: 'finance-worker-boot-test-files',
    });
    const { WorkerModule } = await import('./worker.module');
    moduleRef = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
  }, 60_000);

  afterAll(async () => {
    await moduleRef?.close();
  });

  it.each(FINANCE_WORKER_MODULES)('loads %s in the worker', (_name, Class) => {
    expect(moduleRef.get(Class, { strict: false })).toBeInstanceOf(Class);
  });
});
