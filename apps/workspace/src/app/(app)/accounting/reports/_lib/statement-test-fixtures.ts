import type { StatementDto } from '@bos/contracts';

export function makeStatementDto(overrides: Partial<StatementDto> = {}): StatementDto {
  return {
    kind: 'profit_and_loss',
    layoutId: '22222222-2222-4222-8222-222222222222',
    isExample: true,
    reviewed: false,
    from: '2026-07-01',
    to: '2026-07-31',
    compareFrom: null,
    compareTo: null,
    drillFrom: '2026-07-01',
    booksState: 'trial',
    unpostedEvents: 0,
    unmappedCodes: [],
    lines: [],
    ...overrides,
  };
}
