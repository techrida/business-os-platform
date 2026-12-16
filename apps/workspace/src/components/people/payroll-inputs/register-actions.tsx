'use client';

import type { PayrollRegisterDetailDto } from '@bos/contracts';
import { useRouter } from 'next/navigation';

import { lockRegisterAction, rebuildRegisterAction } from '@/app/(app)/payroll-inputs/actions';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { DownloadButton } from '@/components/ui/download-button';
import { toast } from '@/components/ui/toast';

import { ReopenDialog } from './reopen-dialog';

export interface RegisterActionsProps {
  register: PayrollRegisterDetailDto;
  canPrepare: boolean;
  canLock: boolean;
  canReopenPeriod: boolean;
}

export function RegisterActions({
  register,
  canPrepare,
  canLock,
  canReopenPeriod,
}: RegisterActionsProps): React.JSX.Element {
  const router = useRouter();
  return (
    <div>
      {register.status === 'draft' && canPrepare ? (
        <ConfirmDialog
          trigger={<Button variant="secondary">Rebuild</Button>}
          title="Rebuild this register?"
          description="The lines and exceptions are read again from attendance, leave and advances. Waivers stay on exceptions that come back."
          confirmLabel="Rebuild"
          onConfirm={async () => {
            const result = await rebuildRegisterAction(register.id, register.version);
            if (result.ok) {
              toast.success('Done');
              router.refresh();
              return undefined;
            }
            toast.error(result.error);
            return false;
          }}
        />
      ) : null}{' '}
      {register.status === 'draft' && canLock ? (
        <ConfirmDialog
          trigger={<Button>Lock</Button>}
          title="Lock this register?"
          description="Payroll can use a locked register. It can only change again through an approved reopen."
          confirmLabel="Lock"
          onConfirm={async () => {
            const result = await lockRegisterAction(register.id, register.version);
            if (result.ok) {
              toast.success('Done');
              router.refresh();
              return undefined;
            }
            toast.error(result.error);
            return false;
          }}
        />
      ) : null}{' '}
      {register.status === 'locked' && canLock ? (
        <ReopenDialog
          registerId={register.id}
          expectedVersion={register.version}
          canReopenPeriod={canReopenPeriod}
        />
      ) : null}{' '}
      <DownloadButton
        url={`/payroll-inputs/${register.id}/export`}
        name="payroll-inputs.csv"
        expectType="text/csv"
      >
        Download
      </DownloadButton>
    </div>
  );
}
