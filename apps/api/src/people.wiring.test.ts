import 'reflect-metadata';

import { randomBytes } from 'node:crypto';

import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AttendanceModule } from './modules/attendance/attendance.module';
import { AttendanceWorkerModule } from './modules/attendance/attendance.worker.module';
import { EmployeeDocumentsModule } from './modules/employee-documents/employee-documents.module';
import { EmployeesModule } from './modules/employees/employees.module';
import { EmployeesWorkerModule } from './modules/employees/employees.worker.module';
import { ExpensesModule } from './modules/expenses/expenses.module';
import { LeaveModule } from './modules/leave/leave.module';
import { PayrollInputsModule } from './modules/payroll-inputs/payroll-inputs.module';
import { PeopleJobsWorkerModule } from './modules/people-retention/people-jobs.worker.module';
import { PeopleRetentionModule } from './modules/people-retention/people-retention.module';
import { PeopleRetentionWorkerModule } from './modules/people-retention/people-retention.worker.module';
import { PerformanceModule } from './modules/performance/performance.module';
import { WorkCalendarModule } from './modules/work-calendar/work-calendar.module';

// The People lane's modules are registered once, by H01 (P7), and each People unit fills its own. This compiles the
// real AppModule and WorkerModule graphs (no init(), no connection, the URLs point at a closed port, as
// app.lost-wiring.test.ts and worker.module.boot.test.ts do) and asks each for every People module.
describe('AppModule loads the People modules', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    Object.assign(process.env, {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:1/none',
      VALKEY_URL: 'redis://127.0.0.1:1',
      GOTENBERG_URL: 'http://127.0.0.1:1',
      FILES_ROOT: 'people-wiring-test-files',
      OIDC_ISSUER: 'http://127.0.0.1:1',
      OIDC_AUDIENCE: 'people-wiring-test',
      OIDC_CLIENT_ID: 'people-wiring-test-client',
      FIELD_ENC_KEYS: `k1:${randomBytes(32).toString('base64')}`,
    });
    const { AppModule } = await import('./app.module');
    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  }, 60_000);

  afterAll(async () => {
    await moduleRef?.close();
  });

  it('resolves each of the nine People modules', () => {
    for (const module of [
      EmployeesModule,
      EmployeeDocumentsModule,
      WorkCalendarModule,
      LeaveModule,
      ExpensesModule,
      AttendanceModule,
      PerformanceModule,
      PayrollInputsModule,
      PeopleRetentionModule,
    ]) {
      expect(moduleRef.get(module, { strict: false }), module.name).toBeDefined();
    }
  });
});

describe('WorkerModule loads the People worker modules', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    Object.assign(process.env, {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:1/none',
      VALKEY_URL: 'redis://127.0.0.1:1',
      GOTENBERG_URL: 'http://127.0.0.1:1',
      FILES_ROOT: 'people-wiring-test-files',
    });
    const { WorkerModule } = await import('./worker.module');
    moduleRef = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
  }, 60_000);

  afterAll(async () => {
    await moduleRef?.close();
  });

  it('resolves the four People worker modules', () => {
    for (const module of [
      EmployeesWorkerModule,
      PeopleRetentionWorkerModule,
      AttendanceWorkerModule,
      PeopleJobsWorkerModule,
    ]) {
      expect(moduleRef.get(module, { strict: false }), module.name).toBeDefined();
    }
  });
});
