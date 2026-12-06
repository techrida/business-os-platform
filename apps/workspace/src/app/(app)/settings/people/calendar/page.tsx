import { randomUUID } from 'node:crypto';

import {
  BsYearSchema,
  BS_CALENDAR_FIRST_YEAR,
  BS_CALENDAR_LAST_YEAR,
  type CalendarDayDto,
  type HolidayDto,
  type WeekendRuleDto,
} from '@bos/contracts';
import { BS_MONTH_NAMES_EN, bsMonthOfDay, bsMonthRange, kathmanduDateString } from '@bos/locale';
import type { Metadata } from 'next';
import Link from 'next/link';

import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { MonthGrid, type MonthGridDay } from '@/components/ui/month-grid';
import { Page, PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { getCalendarDays, getHolidayYear, listWeekendRules } from '@/lib/api-work-calendar';

import { BackToSettings } from '../../_components/back-link';
import styles from '../../_components/settings.module.css';
import admin from '../../admin.module.css';
import { requireSection } from '../../guard';
import { section } from '../../section';
import { SectionError } from '../../ui';
import {
  AddHolidayForm,
  DeleteHolidayButton,
  PublishYearButton,
  WeekendForm,
} from './calendar-forms';
import local from './calendar.module.css';
import {
  HOLIDAY_AUDIENCE_LABELS,
  HOLIDAY_KIND_LABELS,
  HOLIDAY_YEAR_STATUS_LABELS,
  UNCONFIRMED_TEXT,
  WEEKEND_NOTE,
} from './copy';

// Settings > People > Calendar and holidays (P7 unit H09; US-509): confirm the weekend days, enter the holidays of a
// BS year by BS date, publish the year, and see one BS month. Each panel reads its own route and fails on its own.

export const metadata: Metadata = { title: 'Calendar and holidays · Business OS' };

/** The rule in force on `day` (C12), or null. */
function ruleOn(rules: readonly WeekendRuleDto[], day: string): WeekendRuleDto | null {
  return (
    rules.find((r) => r.effectiveFrom <= day && (r.effectiveTo === null || r.effectiveTo >= day)) ??
    null
  );
}

function monthHref(year: number, month: number): string {
  return `?year=${year}&month=${month}`;
}

function gridDay(d: CalendarDayDto): MonthGridDay {
  const day: MonthGridDay = { date: d.date, kind: d.kind === 'half_day' ? 'workday' : d.kind };
  const note = d.holidayName ?? (d.kind === 'half_day' ? 'Half day' : undefined);
  if (note !== undefined) day.note = note;
  return day;
}

function HolidayTable({ year, holidays }: { year: number; holidays: readonly HolidayDto[] }) {
  return (
    <Table caption={`Holidays in ${year}`} className={admin.local ?? ''}>
      <thead>
        <tr>
          <Th>Date</Th>
          <Th>Name</Th>
          <Th>Kind</Th>
          <Th>For</Th>
          <Th>Half day</Th>
          <Th align="end">
            <span className="sr-only">Actions</span>
          </Th>
        </tr>
      </thead>
      <tbody>
        {holidays.map((h) => (
          <tr key={h.id}>
            <Td>
              {h.bs}
              <br />
              <span className={local.ad}>{h.holidayDate}</span>
            </Td>
            <Th scope="row">
              {h.name}
              {h.nameNp ? (
                <>
                  <br />
                  <span className={local.ad}>{h.nameNp}</span>
                </>
              ) : null}
            </Th>
            <Td>{HOLIDAY_KIND_LABELS[h.kind]}</Td>
            <Td>{HOLIDAY_AUDIENCE_LABELS[h.audience]}</Td>
            <Td>{h.halfDay ? 'Yes' : 'No'}</Td>
            <Td align="end">
              <DeleteHolidayButton id={h.id} version={h.version} name={h.name} />
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

export default async function CalendarSettingsPage(props: {
  searchParams: Promise<{ year?: string; month?: string }>;
}): Promise<React.JSX.Element> {
  const session = await requireSection('people.calendar');
  const searchParams = await props.searchParams;
  const today = kathmanduDateString(new Date());
  const { bsYear: thisYear, bsMonth: thisMonth } = bsMonthOfDay(today);
  const parsedYear = BsYearSchema.safeParse(searchParams.year);
  const year = parsedYear.success ? parsedYear.data : thisYear;
  const monthNumber = /^\d{1,2}$/.test(searchParams.month ?? '') ? Number(searchParams.month) : NaN;
  const month =
    monthNumber >= 1 && monthNumber <= 12 ? monthNumber : year === thisYear ? thisMonth : 1;

  const [rules, holidayYear, days] = await Promise.all([
    section('view weekend days', () => listWeekendRules(session)),
    section('view holidays', () => getHolidayYear(session, year)),
    section('view the calendar', () => {
      const { start, end } = bsMonthRange(year, month);
      return getCalendarDays(session, { from: start, to: end });
    }),
  ]);

  const inForce = rules.ok ? ruleOn(rules.data, today) : null;
  const unconfirmed = inForce === null || !inForce.confirmed;
  const weekend = inForce?.weekendDays ?? [6];
  const half = inForce?.halfDays ?? [];

  const prev =
    month === 1
      ? year > BS_CALENDAR_FIRST_YEAR
        ? monthHref(year - 1, 12)
        : undefined
      : monthHref(year, month - 1);
  const next =
    month === 12
      ? year < BS_CALENDAR_LAST_YEAR
        ? monthHref(year + 1, 1)
        : undefined
      : monthHref(year, month + 1);

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader
        title="Calendar and holidays"
        description="Weekend days and the holiday list of each BS year. Leave and attendance count working days from here."
      />
      <div className={styles.column}>
        <Panel title="Weekend days" description={WEEKEND_NOTE}>
          {unconfirmed ? <Badge tone="warning">{UNCONFIRMED_TEXT}</Badge> : null}
          {rules.ok ? (
            <WeekendForm weekendDays={weekend} halfDays={half} defaultFrom={today} />
          ) : (
            <SectionError message={rules.message} />
          )}
        </Panel>

        <Panel title={`Holidays ${year}`}>
          <div className={local.yearBar}>
            {year > BS_CALENDAR_FIRST_YEAR ? (
              <Link href={`?year=${year - 1}`}>Previous year</Link>
            ) : null}
            {year < BS_CALENDAR_LAST_YEAR ? (
              <Link href={`?year=${year + 1}`}>Next year</Link>
            ) : null}
          </div>
          {!holidayYear.ok ? (
            <SectionError message={holidayYear.message} />
          ) : (
            <>
              <div className={local.yearBar}>
                <Badge tone={holidayYear.data.status === 'published' ? 'success' : 'pending'}>
                  {HOLIDAY_YEAR_STATUS_LABELS[holidayYear.data.status]}
                </Badge>
                {holidayYear.data.status === 'published' ? (
                  <span>{`Revision ${holidayYear.data.revision}`}</span>
                ) : null}
              </div>
              <AddHolidayForm bsYear={year} idempotencyKey={randomUUID()} />
              {holidayYear.data.holidays.length > 0 ? (
                <HolidayTable year={year} holidays={holidayYear.data.holidays} />
              ) : (
                <EmptyState title={`No holidays in ${year} yet`} headingLevel={3}>
                  Add each public and company holiday of the year, then publish the year.
                </EmptyState>
              )}
              <PublishYearButton
                bsYear={year}
                published={holidayYear.data.status === 'published'}
                count={holidayYear.data.holidays.length}
              />
            </>
          )}
        </Panel>

        <Panel title="Month view">
          {days.ok ? (
            <MonthGrid
              label={`Holidays, ${BS_MONTH_NAMES_EN[month - 1]} ${year}`}
              bsYear={year}
              bsMonth={month}
              days={days.data.map(gridDay)}
              {...(prev === undefined ? {} : { prevHref: prev })}
              {...(next === undefined ? {} : { nextHref: next })}
            />
          ) : (
            <SectionError message={days.message} />
          )}
        </Panel>
      </div>
    </Page>
  );
}
