import 'server-only';

import { type TdsRegister, type TdsRegisterDto, TdsRegisterDtoSchema } from '@bos/contracts';

import { call } from './api-procurement';
import type { Session } from './session';

/** One TDS register for a period; `export: '1'` makes the API write the export's audit row. */
export function getTdsRegister(
  session: Session,
  register: TdsRegister,
  query: { from: string; to: string; export?: '1' },
): Promise<TdsRegisterDto> {
  return call(
    session,
    `/v1/tax/tds/${register}?${new URLSearchParams(query)}`,
    TdsRegisterDtoSchema,
  );
}
