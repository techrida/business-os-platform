import 'server-only';

import {
  type CreateWithholdingCodeBody,
  type UpdateWithholdingCodeBody,
  type WithholdingCode,
  type WithholdingCodeDto,
  WithholdingCodeDtoSchema,
  WithholdingCodeSchema,
} from '@bos/contracts';
import { z } from 'zod';

import { call, jsonInit, seg } from './api-procurement';
import type { Session } from './session';

/** Bill-entry lookup; the server supplies the effective payable withholding periods. */
export function listWithholdingCodes(session: Session): Promise<WithholdingCode[]> {
  return call(session, '/v1/withholding-codes', z.array(WithholdingCodeSchema));
}

/** Every period of every code with its flags, for the Settings > Tax editor (settings.finance.write). */
export function listAllWithholdingCodes(session: Session): Promise<WithholdingCodeDto[]> {
  return call(session, '/v1/withholding-codes/all', z.array(WithholdingCodeDtoSchema));
}

export function createWithholdingCode(
  session: Session,
  body: CreateWithholdingCodeBody,
  idempotencyKey: string,
): Promise<WithholdingCodeDto> {
  return call(
    session,
    '/v1/withholding-codes',
    WithholdingCodeDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function updateWithholdingCode(
  session: Session,
  id: string,
  body: UpdateWithholdingCodeBody,
  idempotencyKey: string,
): Promise<WithholdingCodeDto> {
  return call(
    session,
    '/v1/withholding-codes/' + seg(id),
    WithholdingCodeDtoSchema,
    jsonInit('PATCH', body, idempotencyKey),
  );
}

/** The code stops applying after today. */
export function retireWithholdingCode(
  session: Session,
  id: string,
  expectedVersion: number,
  idempotencyKey: string,
): Promise<WithholdingCodeDto> {
  return call(
    session,
    '/v1/withholding-codes/' + seg(id) + '/retire',
    WithholdingCodeDtoSchema,
    jsonInit('POST', { expectedVersion }, idempotencyKey),
  );
}
