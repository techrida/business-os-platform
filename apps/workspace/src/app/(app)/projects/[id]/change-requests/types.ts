import type { ChangeRequestDto } from '@bos/contracts';

export type VisibleChangeRequest = Omit<ChangeRequestDto, 'budgetImpact'> &
  Partial<Pick<ChangeRequestDto, 'budgetImpact'>>;
