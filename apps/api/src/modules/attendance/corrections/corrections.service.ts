import type {
  AttendanceCorrectionDto,
  CreateAttendanceCorrectionBody,
  ListAttendanceCorrectionsQuery,
  PeopleVersionBodySchema,
  UpdateAttendanceCorrectionBody,
} from '@bos/contracts';
import { attendanceCorrections } from '@bos/db';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { z } from 'zod';

import type { Principal } from '../../../platform/authz/principal';
import { DB, type Db } from '../../../platform/db/db.module';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { EmployeesService } from '../../employees/employees.service';
import { ReportingLineService } from '../../employees/structure/reporting-line.service';
import { AttendanceCaller } from '../attendance.caller';
import { ATTENDANCE_CLOCK } from '../days/attendance-days.service';
import { AttendancePeriodsService } from '../periods/periods.service';

type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;

export const ATTENDANCE_CORRECTION_SERIES = 'ATC';
export const CORRECTION_SUBMIT_COMMAND = 'attendance.correction.submit';
export type AttendanceCorrectionRow = typeof attendanceCorrections.$inferSelect;

export interface CorrectionHead {
  row: AttendanceCorrectionRow;
  employeeUserId: string | null;
  employeeNo: string;
  legalName: string;
  preferredName: string | null;
}

@Injectable()
export class AttendanceCorrectionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: AttendanceCaller,
    private readonly employees: EmployeesService,
    private readonly reporting: ReportingLineService,
    private readonly periods: AttendancePeriodsService,
    private readonly approvals: ApprovalsService,
    private readonly numbering: NumberingService,
    @Optional() @Inject(ATTENDANCE_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  async create(body: CreateAttendanceCorrectionBody): Promise<AttendanceCorrectionDto> {
    void body;
    await Promise.resolve();
    throw new Error('not implemented');
  }

  async update(id: string, body: UpdateAttendanceCorrectionBody): Promise<AttendanceCorrectionDto> {
    void id;
    void body;
    await Promise.resolve();
    throw new Error('not implemented');
  }

  async submit(
    id: string,
    body: PeopleVersionBody,
    idempotencyKey: string,
  ): Promise<AttendanceCorrectionDto> {
    void id;
    void body;
    void idempotencyKey;
    await Promise.resolve();
    throw new Error('not implemented');
  }

  async cancel(id: string, body: PeopleVersionBody): Promise<AttendanceCorrectionDto> {
    void id;
    void body;
    await Promise.resolve();
    throw new Error('not implemented');
  }

  async list(
    query: ListAttendanceCorrectionsQuery,
  ): Promise<{ items: AttendanceCorrectionDto[]; total: number }> {
    void query;
    await Promise.resolve();
    throw new Error('not implemented');
  }

  async get(id: string): Promise<AttendanceCorrectionDto> {
    void id;
    await Promise.resolve();
    throw new Error('not implemented');
  }

  async loadHead(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    lock: 'update' | 'share' | null,
  ): Promise<CorrectionHead | null> {
    void tx;
    void scope;
    void id;
    void lock;
    await Promise.resolve();
    throw new Error('not implemented');
  }

  async mayRead(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    head: CorrectionHead,
  ): Promise<boolean> {
    void tx;
    void scope;
    void principal;
    void head;
    await Promise.resolve();
    throw new Error('not implemented');
  }
}
