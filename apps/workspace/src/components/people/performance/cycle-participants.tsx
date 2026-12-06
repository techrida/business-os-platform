'use client';

import type { PerformanceCycleDetailDto } from '@bos/contracts';

import type { EmployeeOption } from '@/components/ui/employee-picker';

// Who takes part in a review cycle (P7 unit H24): add one, add everyone or remove one while the cycle is a draft.

export interface CycleParticipantsProps {
  cycle: PerformanceCycleDetailDto;
  employees: readonly EmployeeOption[];
}

export function CycleParticipants(_props: CycleParticipantsProps): React.JSX.Element {
  throw new Error('not implemented');
}
