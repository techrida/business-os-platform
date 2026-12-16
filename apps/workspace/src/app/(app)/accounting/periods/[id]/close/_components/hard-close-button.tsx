'use client';

import type { FiscalPeriodDto } from '@bos/contracts';

import { TransactionFormDialog } from '@/components/p3/transaction-form-dialog';
import { Field, Textarea } from '@/components/ui/field';
import { HeaderAction } from '@/components/ui/header-action';
import { hardClosePeriodAction } from '@/app/(app)/accounting/periods/actions';
import { initialPeriodFormState } from '@/app/(app)/accounting/periods/_lib/state';

export function HardCloseButton({
  period,
  canHardClose,
  missingChecks,
}: {
  period: FiscalPeriodDto;
  canHardClose: boolean;
  missingChecks: readonly string[];
}) {
  if (period.status !== 'soft_closed') return null;
  if (!canHardClose) {
    return (
      <HeaderAction
        missing={
          missingChecks.length > 0
            ? missingChecks.map((label) => `No close check is installed for ${label}.`)
            : ['Sign every checklist item first.']
        }
        missingTitle="Cannot hard close yet"
      >
        Hard close
      </HeaderAction>
    );
  }
  return (
    <TransactionFormDialog
      trigger="Hard close"
      destructive
      title={`Hard close ${period.name}`}
      description="A hard-closed month takes no documents at all. Reopening it needs the Founder's approval. Another person than the one who soft closed it must do this."
      submit="Hard close"
      successMessage="Month hard closed"
      initial={initialPeriodFormState(`${period.id}-hard-${period.version}`)}
      action={hardClosePeriodAction}
      reloadHref={`/accounting/periods/${period.id}/close`}
    >
      {(state) => (
        <>
          <input type="hidden" name="id" value={period.id} />
          <input type="hidden" name="expectedVersion" value={period.version} />
          <Field
            label="Reason you are closing it alone"
            hint="Only needed when nobody else may close periods."
            error={state.errors?.soleEligibleReason}
          >
            {(props) => <Textarea {...props} name="soleEligibleReason" maxLength={500} rows={3} />}
          </Field>
        </>
      )}
    </TransactionFormDialog>
  );
}
