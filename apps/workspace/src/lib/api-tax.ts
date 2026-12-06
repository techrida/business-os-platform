import 'server-only';

import { type TdsRegister, type TdsRegisterDto, TdsRegisterDtoSchema } from '@bos/contracts';

import { call } from './api-procurement';
import type { Session } from './session';

/** One TDS register for a period; `export: '1'` POSTs to the export route, which writes the audit row. */
export function getTdsRegister(
  session: Session,
  register: TdsRegister,
  query: { from: string; to: string; export?: '1' },
): Promise<TdsRegisterDto> {
  const { export: exporting, ...period } = query;
  if (exporting === '1')
    return call(session, `/v1/tax/tds/${register}/export`, TdsRegisterDtoSchema, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(period),
    });
  return call(
    session,
    `/v1/tax/tds/${register}?${new URLSearchParams(period)}`,
    TdsRegisterDtoSchema,
  );
}
