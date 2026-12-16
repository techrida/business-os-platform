import type { TestCalculationDto } from '@bos/contracts';

export type PayrollFormState =
  | { status: 'idle' }
  | { status: 'done'; message: string }
  | { status: 'error'; message: string; fields: Record<string, string> }
  | { status: 'calculated'; result: TestCalculationDto };

export const idleState: PayrollFormState = { status: 'idle' };
