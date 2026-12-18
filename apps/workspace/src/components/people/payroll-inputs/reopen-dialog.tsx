'use client';

import type { PeriodReopenScopeValue } from '@bos/contracts';
import { useRouter } from 'next/navigation';

import { reopenRegisterAction } from '@/app/(app)/payroll-inputs/actions';
import { Button } from '@/components/ui/button';

import { ReopenPeriodDialog } from '../reopen-period-dialog';

const SCOPE_LABELS: Readonly<Record<PeriodReopenScopeValue, string>> = {
  register_only: 'Only the payroll inputs',
  period_and_register: 'The attendance period and the payroll inputs',
};

export interface ReopenDialogProps {
  registerId: string;
  expectedVersion: number;
  canReopenPeriod: boolean;
}

export function ReopenDialog({
  registerId,
  expectedVersion,
  canReopenPeriod,
}: ReopenDialogProps): React.JSX.Element {
  const router = useRouter();
  const scopes: readonly PeriodReopenScopeValue[] = canReopenPeriod
    ? ['register_only', 'period_and_register']
    : ['register_only'];

  return (
    <ReopenPeriodDialog
      trigger={<Button variant="secondary">Ask to reopen</Button>}
      title="Ask to reopen"
      scopes={scopes}
      scopeLabels={SCOPE_LABELS}
      submitLabel="Send request"
      showCancel
      errorMode="toast"
      onSubmit={async ({ scope, reason }) => {
        const result = await reopenRegisterAction(registerId, expectedVersion, scope, reason);
        return result.ok
          ? { ok: true, message: 'Reopen request sent for approval' }
          : { ok: false, message: result.error };
      }}
      onSuccess={() => router.refresh()}
    />
  );
}
