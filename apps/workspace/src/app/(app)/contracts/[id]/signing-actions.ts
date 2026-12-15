'use server';

import { randomUUID } from 'node:crypto';

import {
  CountersignBodySchema,
  CreateSignatureRequestBodySchema,
  RecordSignedCopyBodySchema,
  VoidSignatureRequestBodySchema,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import { IDEMPOTENCY_KEY } from '@/components/p2/crm/action-helpers';
import { ApiError } from '@/lib/api';
import { isStepUpRequired, redirectToStepUp, requireStaffSession } from '@/lib/bff';
import {
  countersignContract,
  recordSignedCopy,
  remindSignatureRequest,
  sendForSignature,
  voidSignatureRequest,
} from '@/lib/api-contracts';
import { getPermissionCheck } from '@/lib/live-permissions';
import { peekSession } from '@/lib/session';

export interface SigningActionState {
  key: string;
  error?: string;
  saved?: string;
  done?: boolean;
  reload?: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const field = (form: FormData, key: string): string => {
  const value = form.get(key);
  return typeof value === 'string' ? value : '';
};

function parseBase(form: FormData, needVersion = true) {
  const contractId = field(form, 'contractId');
  const versionId = field(form, 'versionId');
  const requestId = field(form, 'requestId');
  const expectedVersion = Number(field(form, 'expectedVersion'));
  const key = field(form, 'idempotencyKey');
  if (
    !UUID.test(contractId) ||
    (needVersion && !UUID.test(versionId)) ||
    (requestId !== '' && !UUID.test(requestId)) ||
    (needVersion && (!Number.isInteger(expectedVersion) || expectedVersion < 1))
  ) {
    return null;
  }
  return {
    contractId,
    versionId,
    requestId,
    expectedVersion,
    key: IDEMPOTENCY_KEY.test(key) ? key : randomUUID(),
  };
}

function apiCode(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  const body = error.body as { error?: { code?: unknown } } | undefined;
  return typeof body?.error?.code === 'string' ? body.error.code : null;
}

function refusal(error: unknown): { error: string; reload?: boolean } {
  const code = apiCode(error);
  if (code === 'step_up_required') return { error: 'Sign in again to countersign.' };
  if (code === 'contract_version_stale' || code === 'stale_version')
    return { error: 'This page is out of date. Reload and try again.', reload: true };
  if (code === 'signing_switched_off') return { error: 'Signing in the app is switched off.' };
  if (code === 'signature_request_closed' || code === 'not_your_turn')
    return { error: 'This request can no longer be changed. Reload the page.', reload: true };
  if (code === 'attachment_not_clean')
    return { error: 'The file is still being checked. Try again in a minute.' };
  if (code === 'invalid_signed_copy_document') return { error: 'Choose a valid signed copy file.' };
  return { error: 'The signing request could not be completed. Try again.' };
}

async function allowed(contractId: string) {
  const session = await requireStaffSession('/contracts/' + contractId);
  return { session, can: await getPermissionCheck(session) };
}

export async function sendForSignatureAction(
  prev: SigningActionState,
  form: FormData,
): Promise<SigningActionState> {
  const base = parseBase(form);
  if (!base)
    return { key: prev.key, error: 'This form is incomplete. Reload and try again.', reload: true };
  const customerSignerId = field(form, 'customerSignerId');
  const companySignerId = field(form, 'companySignerId');
  const order = field(form, 'order');
  const expiresOn = field(form, 'expiresOn');
  const signers = [
    { party: 'customer' as const, userId: customerSignerId, title: null },
    { party: 'company' as const, userId: companySignerId, title: null },
  ];
  const ordered = order === 'company_first' ? [...signers].reverse() : signers;
  const parsed = CreateSignatureRequestBodySchema.safeParse({
    signers: ordered,
    expectedVersion: base.expectedVersion,
    ...(expiresOn ? { expiresOn } : {}),
  });
  if (!parsed.success)
    return { key: base.key, error: 'Choose one customer signer and one company signatory.' };
  const { session, can } = await allowed(base.contractId);
  if (!can('contract.send'))
    return { key: base.key, error: 'Your roles do not include sending contracts.' };
  try {
    await sendForSignature(session, base.contractId, base.versionId, parsed.data, base.key);
  } catch (error) {
    const result = refusal(error);
    return { key: result.reload ? randomUUID() : base.key, ...result };
  }
  revalidatePath('/contracts/' + base.contractId);
  return { key: randomUUID(), saved: 'Sent for signature.' };
}

export async function countersignAction(
  prev: SigningActionState,
  form: FormData,
): Promise<SigningActionState> {
  const base = parseBase(form, false);
  if (!base || !UUID.test(base.requestId))
    return { key: prev.key, error: 'This form is incomplete. Reload and try again.', reload: true };
  const parsed = CountersignBodySchema.safeParse({
    method: field(form, 'method'),
    ...(field(form, 'typedName') ? { typedName: field(form, 'typedName').trim() } : {}),
    ...(field(form, 'signatureDocumentId')
      ? { signatureDocumentId: field(form, 'signatureDocumentId') }
      : {}),
    consent: field(form, 'consent') === 'on',
    consentTextVersion: field(form, 'consentTextVersion'),
    documentSha256: field(form, 'documentSha256'),
  });
  if (!parsed.success)
    return { key: base.key, error: 'Complete the signing details and agree to the contract.' };
  const { session, can } = await allowed(base.contractId);
  if (!can('contract.sign'))
    return { key: base.key, error: 'Your roles do not include signing contracts.' };
  try {
    const idToken = (await peekSession(session.id))?.idToken;
    await countersignContract(session, base.requestId, parsed.data, base.key, idToken);
  } catch (error) {
    if (isStepUpRequired(error)) redirectToStepUp('/contracts/' + base.contractId);
    const result = refusal(error);
    return { key: result.reload ? randomUUID() : base.key, ...result };
  }
  revalidatePath('/contracts/' + base.contractId);
  return { key: randomUUID(), saved: 'Contract signed.' };
}

export async function voidRequestAction(
  prev: SigningActionState,
  form: FormData,
): Promise<SigningActionState> {
  const base = parseBase(form, false);
  if (!base || !UUID.test(base.requestId))
    return { key: prev.key, error: 'This form is incomplete. Reload and try again.', reload: true };
  const parsed = VoidSignatureRequestBodySchema.safeParse({
    reason: field(form, 'reason').trim(),
    expectedVersion: Number(field(form, 'expectedVersion')),
  });
  if (!parsed.success) return { key: base.key, error: 'Enter a reason for voiding the request.' };
  const { session, can } = await allowed(base.contractId);
  if (!can('contract.send'))
    return { key: base.key, error: 'Your roles do not include sending contracts.' };
  try {
    await voidSignatureRequest(session, base.requestId, parsed.data, base.key);
  } catch (error) {
    const result = refusal(error);
    return { key: result.reload ? randomUUID() : base.key, ...result };
  }
  revalidatePath('/contracts/' + base.contractId);
  return { key: randomUUID(), saved: 'Request voided.' };
}

export async function remindAction(
  prev: SigningActionState,
  form: FormData,
): Promise<SigningActionState> {
  const base = parseBase(form, false);
  if (!base || !UUID.test(base.requestId))
    return { key: prev.key, error: 'This form is incomplete. Reload and try again.', reload: true };
  const { session, can } = await allowed(base.contractId);
  if (!can('contract.send'))
    return { key: base.key, error: 'Your roles do not include sending contracts.' };
  try {
    await remindSignatureRequest(session, base.requestId, base.key);
  } catch (error) {
    const result = refusal(error);
    return { key: result.reload ? randomUUID() : base.key, ...result };
  }
  revalidatePath('/contracts/' + base.contractId);
  return { key: randomUUID(), saved: 'Reminder sent.' };
}

export async function recordSignedCopyAction(
  prev: SigningActionState,
  form: FormData,
): Promise<SigningActionState> {
  const base = parseBase(form);
  if (!base)
    return { key: prev.key, error: 'This form is incomplete. Reload and try again.', reload: true };
  const parsed = RecordSignedCopyBodySchema.safeParse({
    documentId: field(form, 'documentId'),
    signedOn: field(form, 'signedOn'),
    signerNames: field(form, 'signerNames').trim(),
    expectedVersion: base.expectedVersion,
  });
  if (!parsed.success)
    return { key: base.key, error: 'Choose a file, date, and the signers’ names.' };
  const { session, can } = await allowed(base.contractId);
  if (!can('contract.sign'))
    return { key: base.key, error: 'Your roles do not include signing contracts.' };
  try {
    await recordSignedCopy(session, base.contractId, base.versionId, parsed.data, base.key);
  } catch (error) {
    const result = refusal(error);
    return { key: result.reload ? randomUUID() : base.key, ...result };
  }
  revalidatePath('/contracts/' + base.contractId);
  return { key: randomUUID(), saved: 'Signed copy recorded.' };
}
