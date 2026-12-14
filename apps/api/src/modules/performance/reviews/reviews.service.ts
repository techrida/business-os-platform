import type {
  EmployeeRefDto,
  ListPerformanceReviewsQuery,
  PerformanceCycleStatus,
  PerformanceGoalDto,
  PerformanceReviewDto,
  PerformanceReviewListItemDto,
  PerformanceTemplateSpec,
} from '@bos/contracts';
import { employees, performanceReviews } from '@bos/db';
import { Inject, Injectable, Optional } from '@nestjs/common';

import type { Principal } from '../../../platform/authz/principal';
import { DB, type Db } from '../../../platform/db/db.module';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { displayNameOf } from '../../employees/employees.rules';
import { EmployeesService } from '../../employees/employees.service';
import { ReportingLineService } from '../../employees/structure/reporting-line.service';
import { PerformanceCaller } from '../performance.caller';
import type { ReviewViewer } from './review-visibility';

/** Injection token for a test clock (pattern apps/api/src/modules/timesheets/cost-rates.service.ts:58-59). */
export const PERFORMANCE_REVIEWS_CLOCK = Symbol('PERFORMANCE_REVIEWS_CLOCK');

export type ReviewRow = typeof performanceReviews.$inferSelect;
export type EmployeeRow = typeof employees.$inferSelect;
export interface ReviewBundle {
  review: ReviewRow;
  cycle: {
    id: string;
    name: string;
    status: PerformanceCycleStatus;
    periodStart: string;
    periodEnd: string;
    selfDue: string | null;
    managerDue: string | null;
  };
  spec: PerformanceTemplateSpec;
  employee: EmployeeRow;
  manager: EmployeeRow | null;
}

export function employeeRef(row: EmployeeRow): EmployeeRefDto {
  return {
    id: row.id,
    employeeNo: row.employeeNo,
    displayName: displayNameOf(row),
    userId: row.userId,
  };
}

@Injectable()
export class PerformanceReviewsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PerformanceCaller,
    private readonly employeesService: EmployeesService,
    private readonly reporting: ReportingLineService,
    private readonly documents: DocumentsService,
    @Optional()
    @Inject(PERFORMANCE_REVIEWS_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {
    void this.db;
    void this.caller;
    void this.employeesService;
    void this.reporting;
    void this.documents;
    void this.clock;
  }

  today(): string {
    throw new Error('not implemented');
  }

  now(): Date {
    throw new Error('not implemented');
  }

  loadBundle(
    _tx: DbTransaction,
    _scope: TxScope,
    _reviewId: string,
    _lock: 'update' | 'share' | null,
  ): Promise<ReviewBundle | null> {
    throw new Error('not implemented');
  }

  viewerFor(
    _tx: DbTransaction,
    _scope: TxScope,
    _principal: Principal,
    _bundle: ReviewBundle,
  ): Promise<ReviewViewer> {
    throw new Error('not implemented');
  }

  requireReadable(
    _tx: DbTransaction,
    _scope: TxScope,
    _principal: Principal,
    _reviewId: string,
    _lock: 'update' | 'share' | null,
  ): Promise<{ bundle: ReviewBundle; viewer: ReviewViewer }> {
    throw new Error('not implemented');
  }

  toDto(
    _tx: DbTransaction,
    _scope: TxScope,
    _bundle: ReviewBundle,
    _viewer: ReviewViewer,
  ): Promise<PerformanceReviewDto> {
    throw new Error('not implemented');
  }

  goalDtos(
    _tx: DbTransaction,
    _scope: TxScope,
    _bundle: ReviewBundle,
    _viewer: ReviewViewer,
  ): Promise<PerformanceGoalDto[]> {
    throw new Error('not implemented');
  }

  list(
    _query: ListPerformanceReviewsQuery,
  ): Promise<{ items: PerformanceReviewListItemDto[]; total: number }> {
    throw new Error('not implemented');
  }

  get(_id: string): Promise<PerformanceReviewDto> {
    throw new Error('not implemented');
  }
}
