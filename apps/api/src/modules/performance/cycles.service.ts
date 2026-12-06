// Review cycles (P7 unit H24, sections 8d and 8e). Bodies arrive in step 9.
import type {
  CreatePerformanceCycleBody,
  PeopleVersionBodySchema,
  PerformanceCycleDetailDto,
  PerformanceCycleDto,
  PutCycleParticipantsBody,
  UpdatePerformanceCycleBody,
} from '@bos/contracts';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { z } from 'zod';

import { DB, type Db } from '../../platform/db/db.module';
import { NotifyService } from '../../platform/notify/notify.service';
import { EmployeesService } from '../employees/employees.service';
import { ReportingLineService } from '../employees/structure/reporting-line.service';
import { PERFORMANCE_CLOCK, systemClock, type PerformanceClock } from './performance.clock';
import { PerformanceCaller } from './performance.caller';

type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;

@Injectable()
export class PerformanceCyclesService {
  constructor(
    @Inject(DB) readonly db: Db,
    readonly caller: PerformanceCaller,
    readonly employees: EmployeesService,
    readonly line: ReportingLineService,
    readonly notify: NotifyService,
    @Optional()
    @Inject(PERFORMANCE_CLOCK)
    readonly clock: PerformanceClock = systemClock,
  ) {}

  list(): Promise<PerformanceCycleDto[]> {
    throw new Error('not implemented');
  }

  get(_id: string): Promise<PerformanceCycleDetailDto> {
    throw new Error('not implemented');
  }

  create(_body: CreatePerformanceCycleBody): Promise<PerformanceCycleDto> {
    throw new Error('not implemented');
  }

  update(_id: string, _body: UpdatePerformanceCycleBody): Promise<PerformanceCycleDto> {
    throw new Error('not implemented');
  }

  putParticipants(_id: string, _body: PutCycleParticipantsBody): Promise<PerformanceCycleDetailDto> {
    throw new Error('not implemented');
  }

  open(_id: string, _body: PeopleVersionBody): Promise<PerformanceCycleDto> {
    throw new Error('not implemented');
  }

  advance(_id: string, _body: PeopleVersionBody): Promise<PerformanceCycleDto> {
    throw new Error('not implemented');
  }

  close(_id: string, _body: PeopleVersionBody): Promise<PerformanceCycleDto> {
    throw new Error('not implemented');
  }

  discard(_id: string, _body: PeopleVersionBody): Promise<PerformanceCycleDto> {
    throw new Error('not implemented');
  }
}