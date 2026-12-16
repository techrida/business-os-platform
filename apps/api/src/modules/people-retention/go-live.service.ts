import type { PeopleGoLiveDto } from '@bos/contracts';
import { RETENTION_DATA_CLASSES } from '@bos/contracts';
import {
  employeeDocumentTypes,
  expenseCategories,
  holidayYears,
  leaveTypePolicies,
  leaveTypes,
  leaveYears,
  performanceTemplateVersions,
  scoped,
  shifts,
  workCalendarWeekendRules,
} from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { bsMonthOfDay } from '@bos/locale';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { and, eq, gte, isNull, lte, ne, or } from 'drizzle-orm';

import { DB, type Db } from '../../platform/db/db.module';
import { READ_ONLY, requestTx, withTx } from '../../platform/db/tx';
import type { DbTransaction, TxScope } from '../../platform/db/tx';
import { readSetting } from '../../platform/settings/settings.service';
import { goLiveItems, goLiveReady, type GoLiveItemKey } from './go-live.items';
import { RetentionService } from './retention.service';

export const PEOPLE_GO_LIVE_CLOCK = Symbol('PEOPLE_GO_LIVE_CLOCK');

@Injectable()
export class PeopleGoLiveService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly retention: RetentionService,
    @Optional() @Inject(PEOPLE_GO_LIVE_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  /** The checklist of the caller's entity. */
  get(): Promise<PeopleGoLiveDto> {
    const { scope, actor } = requestTx();
    const today = kathmanduDateString(this.clock());
    return withTx(this.db, scope, actor, (tx) => this.checklist(tx, scope, today), READ_ONLY);
  }

  /** The same for a given transaction and scope (tests, and X-U06 if it wants it). */
  async checklist(tx: DbTransaction, scope: TxScope, today: string): Promise<PeopleGoLiveDto> {
    const s = scoped(scope);
    const passed = new Map<GoLiveItemKey, boolean>();

    for (const dataClass of RETENTION_DATA_CLASSES) {
      passed.set(`retention.${dataClass}`, await this.retention.isSet(tx, scope, dataClass));
    }

    const weekendRules = await tx
      .select({ confirmedAt: workCalendarWeekendRules.confirmedAt })
      .from(workCalendarWeekendRules)
      .where(
        s.where(
          workCalendarWeekendRules,
          and(
            lte(workCalendarWeekendRules.effectiveFrom, today),
            or(
              isNull(workCalendarWeekendRules.effectiveTo),
              gte(workCalendarWeekendRules.effectiveTo, today),
            ),
          ),
        ),
      );
    passed.set(
      'calendar.weekend_rule',
      weekendRules.length > 0 && weekendRules.every((rule) => rule.confirmedAt !== null),
    );

    const { bsYear } = bsMonthOfDay(today);
    const publishedHolidayYear = await tx
      .select({ id: holidayYears.id })
      .from(holidayYears)
      .where(
        s.where(
          holidayYears,
          and(eq(holidayYears.bsYear, bsYear), eq(holidayYears.status, 'published')),
        ),
      )
      .limit(1);
    passed.set('calendar.holidays_published', publishedHolidayYear.length > 0);

    passed.set(
      'leave.year_basis',
      (await readSetting(tx, scope, 'people.leave.year_basis')).version !== null,
    );

    const openLeaveYear = await tx
      .select({ id: leaveYears.id })
      .from(leaveYears)
      .where(
        s.where(
          leaveYears,
          and(
            eq(leaveYears.status, 'open'),
            lte(leaveYears.startDate, today),
            gte(leaveYears.endDate, today),
          ),
        ),
      )
      .limit(1);
    passed.set('leave.year_open', openLeaveYear.length > 0);

    const activeLeaveTypes = await tx
      .select({ id: leaveTypes.id })
      .from(leaveTypes)
      .where(s.where(leaveTypes, eq(leaveTypes.status, 'active')))
      .limit(1);
    passed.set('leave.types_active', activeLeaveTypes.length > 0);

    const unconfirmedLeaveTypes = await tx
      .select({ id: leaveTypes.id })
      .from(leaveTypes)
      .where(
        s.where(leaveTypes, and(ne(leaveTypes.status, 'retired'), isNull(leaveTypes.confirmedAt))),
      )
      .limit(1);
    passed.set('leave.private_types', unconfirmedLeaveTypes.length === 0);

    const unconfirmedActivePolicies = await tx
      .select({ id: leaveTypePolicies.id })
      .from(leaveTypePolicies)
      .innerJoin(
        leaveTypes,
        and(
          eq(leaveTypePolicies.tenantId, leaveTypes.tenantId),
          eq(leaveTypePolicies.organizationId, leaveTypes.organizationId),
          eq(leaveTypePolicies.leaveTypeId, leaveTypes.id),
          eq(leaveTypes.status, 'active'),
        ),
      )
      .where(
        s.where(
          leaveTypePolicies,
          and(
            lte(leaveTypePolicies.effectiveFrom, today),
            or(
              isNull(leaveTypePolicies.effectiveTo),
              gte(leaveTypePolicies.effectiveTo, today),
            ),
            isNull(leaveTypePolicies.confirmedAt),
          ),
        ),
      )
      .limit(1);
    passed.set('leave.rules_confirmed', unconfirmedActivePolicies.length === 0);

    const activeShifts = await tx
      .select({ id: shifts.id })
      .from(shifts)
      .where(s.where(shifts, eq(shifts.status, 'active')))
      .limit(1);
    passed.set('attendance.shift', activeShifts.length > 0);
    passed.set(
      'attendance.checkin_policy',
      (await readSetting(tx, scope, 'people.attendance.checkin_policy')).version !== null,
    );
    passed.set(
      'attendance.consent_text',
      (await readSetting(tx, scope, 'people.attendance.consent_text')).value !== '',
    );

    const activeExpenseCategories = await tx
      .select({ id: expenseCategories.id })
      .from(expenseCategories)
      .where(s.where(expenseCategories, eq(expenseCategories.status, 'active')))
      .limit(1);
    passed.set('expense.categories', activeExpenseCategories.length > 0);

    const [managementBand, founderBand] = await Promise.all([
      readSetting(tx, scope, 'expense.band.management_npr'),
      readSetting(tx, scope, 'expense.band.founder_npr'),
    ]);
    passed.set('expense.bands', managementBand.version !== null && founderBand.version !== null);
    passed.set(
      'expense.advance_settlement_days',
      (await readSetting(tx, scope, 'expense.advance.settlement_days')).value !== null,
    );

    const publishedPerformanceTemplates = await tx
      .select({ id: performanceTemplateVersions.id })
      .from(performanceTemplateVersions)
      .where(s.where(performanceTemplateVersions, eq(performanceTemplateVersions.status, 'published')))
      .limit(1);
    passed.set('performance.template', publishedPerformanceTemplates.length > 0);

    const defaultDocumentTypes = await tx
      .select({ id: employeeDocumentTypes.id })
      .from(employeeDocumentTypes)
      .where(s.where(employeeDocumentTypes, eq(employeeDocumentTypes.isDefault, true)))
      .limit(1);
    passed.set('documents.types', defaultDocumentTypes.length === 0);

    const items = goLiveItems(passed);
    return { ready: goLiveReady(items), items };
  }
}
