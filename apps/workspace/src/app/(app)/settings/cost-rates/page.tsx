import { CurrencySchema } from '@bos/contracts';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { z } from 'zod';

import { Alert } from '@/components/ui/alert';
import { Page, PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { ApiError } from '@/lib/api';
import { getMemoDirectory } from '@/lib/api-kernel';
import { call } from '@/lib/api-procurement';
import { getWorkdaySettings, listCostRates } from '@/lib/api-timesheets';
import { normalizeEnabled } from '@/lib/enabled-currencies';
import { DISPLAY_ENABLED_FIELD } from '@/lib/enabled-currencies.server';
import { getGrants, hasGrant } from '@/lib/grants';

import { BackToSettings } from '../_components/back-link';
import admin from '../admin.module.css';
import { todayInKathmandu } from '../format';
import { requireSection } from '../guard';
import { PersonFilter, RateCard, WorkdayCard } from './cards';
import styles from './cost-rates.module.css';

export const metadata: Metadata = { title: 'Cost rates · Business OS' };

async function read<T>(run: () => Promise<T>) {
  try {
    return { ok: true as const, data: await run() };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    return {
      ok: false as const,
      message:
        error instanceof ApiError && error.status === 403
          ? 'You do not have access to cost rates.'
          : 'Could not load cost rates. Reload the page to try again.',
    };
  }
}

export default async function CostRatesPage({
  searchParams,
}: {
  searchParams: Promise<{ user?: string | string[] }>;
}) {
  const session = await requireSection('cost-rates');
  const grants = await getGrants(session);
  const canWrite = hasGrant(grants, 'cost_rate.write');
  const { user } = await searchParams;
  const [workday, directory, currencies] = await Promise.all([
    read(() => getWorkdaySettings(session)),
    read(() => getMemoDirectory(session)),
    canWrite
      ? read(async () => {
          const display = await call(
            session,
            '/v1/settings/display',
            z.object({ [DISPLAY_ENABLED_FIELD]: z.array(CurrencySchema).optional() }),
          );
          return normalizeEnabled(display[DISPLAY_ENABLED_FIELD]);
        })
      : null,
  ]);
  const people = directory.ok
    ? directory.data.people.map((person) => ({
        id: person.userId,
        name: person.name,
        role: [person.jobTitle, person.department].filter(Boolean).join(' · ') || 'Staff',
        group: person.department,
      }))
    : [];
  const selected = people.find((person) => person.id === user);
  const rates = selected ? await read(() => listCostRates(session, selected.id)) : null;
  const today = todayInKathmandu();

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader
        title="Cost rates"
        description="Manage working hours and each person's effective-dated cost and billable rates."
      />
      <div className={styles.column}>
        {workday.ok ? (
          <WorkdayCard key={workday.data.version} workday={workday.data} canWrite={canWrite} />
        ) : (
          <Alert tone="error">{workday.message}</Alert>
        )}
        <Panel title="Rate card" description="Rates apply from their effective date.">
          {directory.ok ? (
            <>
              <PersonFilter people={people} userId={selected?.id ?? ''} />
              {currencies && !currencies.ok ? (
                <Alert tone="error">{currencies.message}</Alert>
              ) : null}
              {rates?.ok === false ? (
                <Alert tone="error">{rates.message}</Alert>
              ) : selected && rates?.ok ? (
                <RateCard
                  key={selected.id}
                  person={selected}
                  rates={rates.data}
                  today={today}
                  currencies={currencies?.ok ? currencies.data : []}
                  canWrite={canWrite}
                />
              ) : (
                <p className={styles.muted}>Choose a person to view their rates.</p>
              )}
            </>
          ) : (
            <Alert tone="error">{directory.message}</Alert>
          )}
        </Panel>
      </div>
    </Page>
  );
}
