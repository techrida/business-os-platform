'use client';

import type { AttendancePeriodDto, PeriodReopenScopeValue } from '@bos/contracts';
import { useState } from 'react';

import { requestReopenAction } from '@/app/(app)/attendance/periods/actions';

import { ReopenPeriodDialog } from '../reopen-period-dialog';

export interface ReopenDialogProps {
  period: AttendancePeriodDto;
  scopes: readonly PeriodReopenScopeValue[];
  onDone: () => void;
}

export function ReopenDialog({ period, scopes, onDone }: ReopenDialogProps): React.JSX.Element {
  const [key] = useState(() => crypto.randomUUID());

  return (
    <ReopenPeriodDialog
      open
      onOpenChange={(next) => {
        if (!next) onDone();
      }}
      title={`Ask to reopen ${period.label}`}
      scopes={scopes}
      submitLabel="Send"
      errorMode="inline"
      onSubmit={({ scope, reason }) =>
        requestReopenAction({
          id: period.id,
          expectedVersion: period.version,
          scope,
          reason,
          key,
        })
      }
      onSuccess={onDone}
    />
  );
}
