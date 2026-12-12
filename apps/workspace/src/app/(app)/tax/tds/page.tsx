import type { TdsRegister, TdsRegisterDto } from '@bos/contracts';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { z } from 'zod';

import { Alert } from '@/components/ui/alert';
import { Button, LinkButton } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { EmptyState } from '@/components/ui/empty-state';
import { Field } from '@/components/ui/field';
import { HubDescription, HubLayout } from '@/components/ui/hub-layout';
import { NotReviewedBanner } from '@/components/ui/not-reviewed-banner';
import { Panel } from '@/components/ui/panel';
import { TabNav } from '@/components/ui/tab-nav';
import { getTdsRegister } from '@/lib/api-tax';
import { failureOf } from '@/lib/api-kernel';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { getGrants, hasGrant } from '@/lib/grants';
import { getPermissionCheck } from '@/lib/live-permissions';

import styles from '../../payables/payables.module.css';
import { TdsRegisterTable } from './_components/tds-register-table';

export const metadata: Metadata = { title: 'TDS registers · Business OS' };
export const dynamic = 'force-dynamic';

const PeriodSchema = z
  .strictObject({ from: z.iso.date(), to: z.iso.date() })
  .refine((p) => p.from <= p.to);

const TITLE: Record<TdsRegister, string> = {
  deducted: 'Deducted from vendors',
  withheld: 'Withheld by customers',
};

export default async function TdsRegistersPage({
  searchParams,
}: {
  searchParams: Promise<{
    register?: string | string[];
    from?: string | string[];
    to?: string | string[];
  }>;
}) {
  const session = await requireStaffSession('/tax/tds');
  const can = await getPermissionCheck(session);
  // Started now and awaited after the register read, so the two round trips overlap.
  const numberSystemsRead = getNumberSystems();
  const params = await searchParams;
  const register: TdsRegister = params.register === 'withheld' ? 'withheld' : 'deducted';
  const from = typeof params.from === 'string' ? params.from : '';
  const to = typeof params.to === 'string' ? params.to : '';
  const period = PeriodSchema.safeParse({ from, to });
  const submitted = params.from !== undefined || params.to !== undefined;
  const fromError = submitted && from === '' ? 'Choose the start date.' : undefined;
  const toError = submitted && to === '' ? 'Choose the end date.' : undefined;
  // A tab clicked before dates are chosen carries no empty from/to, so it does not count as a submitted form.
  const tabHref = (r: TdsRegister) => {
    const query = new URLSearchParams({
      register: r,
      ...(from !== '' ? { from } : {}),
      ...(to !== '' ? { to } : {}),
    });
    return `/tax/tds?${query}`;
  };
  const hub = (children: ReactNode) => (
    <HubLayout entryId="core.tax" title="TDS registers" activeHref="/tax/tds" can={can}>
      <HubDescription>
        Tax deducted from vendors on approved bills and withheld by customers on verified receipts,
        by document date. Amounts are in NPR.
      </HubDescription>
      {children}
    </HubLayout>
  );
  // Live grants (GET /v1/me), not the role defaults: an admin may grant the registers to any role.
  if (!hasGrant(await getGrants(session), 'tax.register.read'))
    return hub(
      <Alert tone="info" role="alert">
        Your roles do not include the TDS registers.
      </Alert>,
    );
  let registerDto: TdsRegisterDto | undefined;
  let error: string | undefined;
  if (period.success) {
    try {
      registerDto = await getTdsRegister(session, register, {
        from: period.data.from,
        to: period.data.to,
      });
    } catch (err) {
      error = failureOf(err).message;
    }
  }
  const numberSystems = await numberSystemsRead;
  return hub(
    <>
      <TabNav
        sticky={false}
        label="Register"
        items={[
          { href: tabHref('deducted'), label: TITLE.deducted },
          { href: tabHref('withheld'), label: TITLE.withheld },
        ]}
        activeHref={tabHref(register)}
      />
      <NotReviewedBanner reviewed={registerDto?.reviewed ?? true} />
      <form noValidate method="get" action="/tax/tds" className={styles.filter}>
        <input type="hidden" name="register" value={register} />
        <Field label="From (AD)" error={fromError}>
          {(control) => <DatePicker name="from" defaultValue={from} required {...control} />}
        </Field>
        <Field label="To (AD)" error={toError}>
          {(control) => <DatePicker name="to" defaultValue={to} required {...control} />}
        </Field>
        <Button type="submit" variant="secondary">
          Show register
        </Button>
      </form>
      {!period.success && submitted ? (
        <Alert tone="warning" role="alert">
          Choose valid start and end dates, with the end on or after the start.
        </Alert>
      ) : null}
      {error ? (
        <Alert tone="error" role="alert" title="The register did not load">
          {error}
        </Alert>
      ) : null}
      {registerDto ? (
        <Panel
          title={TITLE[register]}
          actions={
            <LinkButton
              variant="secondary"
              href={`/tax/tds/export?${new URLSearchParams({ register, from, to })}`}
            >
              Export CSV
            </LinkButton>
          }
        >
          <TdsRegisterTable register={register} dto={registerDto} numberSystems={numberSystems} />
        </Panel>
      ) : !error && !submitted ? (
        <EmptyState title="Choose a period." icon="receipt">
          The register and its CSV use the same server totals.
        </EmptyState>
      ) : null}
    </>,
  );
}
