'use server';

import { randomUUID } from 'node:crypto';

import {
  CountersignBodySchema,
  CreateSignatureRequestBodySchema,
  RecordSignedCopyBodySchema,
  VoidSignatureRequestBodySchema,
  type Permission,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import { IDEMPOTENCY_KEY, UUID } from '@/components/p2/crm/action-helpers';
import { apiCodeOf } from '@/lib/api-code';
import { isStepUpRequired, redirectToStepUp, requireStaffSession } from '@/lib/bff';
import {
  countersignContract,
  recordSignedCopy,
  remindSignatureRequest,
  sendForSignature,
  voidSignatureRequest,
} from '@/lib/api-contracts';
import { getPermissionCheck } from '@/lib/live-permissions';
import { peekSession, type Session } from '@/lib/session';

export interface SigningActionState {
  key: string;
  error?: string;
  saved?: string;
  reload?: boolean;
}

const field = (form: FormData, key: string): string => {
  const value = form.get(key);
  return typeof value === 'string' ? value : '';
};

interface SigningBase {
  contractId: string;
  versionId: string;
  requestId: string;
  expectedVersion: number;
  key: string;
}

function parseBase(form: FormData, needVersion = true): SigningBase | null {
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

function refusal(error: unknown): { error: string; reload?: boolean } {
  const code = apiCodeOf(error);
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

async function runSigningAction<T>(
  prev: SigningActionState,
  form: FormData,
  opts: {
    needVersion?: boolean;
    needRequest?: boolean;
    permission: Permission;
    forbiddenMessage: string;
    saved: string;
    stepUp?: boolean;
    parse: (
      base: SigningBase,
      form: FormData,
    ) => { ok: true; data: T } | { ok: false; error: string };
    run: (session: Session, base: SigningBase, data: T) => Promise<void>;
  },
): Promise<SigningActionState> {
  const base = parseBase(form, opts.needVersion ?? true);
  if (!base || (opts.needRequest && !UUID.test(base.requestId)))
    return { key: prev.key, error: 'This form is incomplete. Reload and try again.', reload: true };
  const parsed = opts.parse(base, form);
  if (!parsed.ok) return { key: base.key, error: parsed.error };
  const session = await requireStaffSession('/contracts/' + base.contractId);
  const can = await getPermissionCheck(session);
  if (!can(opts.permission)) return { key: base.key, error: opts.forbiddenMessage };
  try {
    await opts.run(session, base, parsed.data);
  } catch (error) {
    if (opts.stepUp && isStepUpRequired(error)) redirectToStepUp('/contracts/' + base.contractId);
    const result = refusal(error);
    return { key: result.reload ? randomUUID() : base.key, ...result };
  }
  revalidatePath('/contracts/' + base.contractId);
  return { key: randomUUID(), saved: opts.saved };
}

export async function sendForSignatureAction(
  prev: SigningActionState,
  form: FormData,
): Promise<SigningActionState> {
  return runSigningAction(prev, form, {
    permission: 'contract.send',
    forbiddenMessage: 'Your roles do not include sending contracts.',
    saved: 'Sent for signature.',
    parse: (base, data) => {
      const signers = [
        { party: 'customer' as const, userId: field(data, 'customerSignerId'), title: null },
        { party: 'company' as const, userId: field(data, 'companySignerId'), title: null },
      ];
      const ordered = field(data, 'order') === 'company_first' ? [...signers].reverse() : signers;
      const expiresOn = field(data, 'expiresOn');
      const parsed = CreateSignatureRequestBodySchema.safeParse({
        signers: ordered,
        expectedVersion: base.expectedVersion,
        ...(expiresOn ? { expiresOn } : {}),
      });
      return parsed.success
        ? { ok: true, data: parsed.data }
        : { ok: false, error: 'Choose one customer signer and one company signatory.' };
    },
    run: (session, base, data) =>
      sendForSignature(session, base.contractId, base.versionId, data, base.key).then(
        () => undefined,
      ),
  });
}

export async function countersignAction(
  prev: SigningActionState,
  form: FormData,
): Promise<SigningActionState> {
  return runSigningAction(prev, form, {
    needVersion: false,
    needRequest: true,
    permission: 'contract.sign',
    forbiddenMessage: 'Your roles do not include signing contracts.',
    saved: 'Contract signed.',
    stepUp: true,
    parse: (_base, data) => {
      const parsed = CountersignBodySchema.safeParse({
        method: field(data, 'method'),
        ...(field(data, 'typedName') ? { typedName: field(data, 'typedName').trim() } : {}),
        ...(field(data, 'signatureDocumentId')
          ? { signatureDocumentId: field(data, 'signatureDocumentId') }
          : {}),
        consent: field(data, 'consent') === 'on',
        consentTextVersion: field(data, 'consentTextVersion'),
        documentSha256: field(data, 'documentSha256'),
      });
      return parsed.success
        ? { ok: true, data: parsed.data }
        : { ok: false, error: 'Complete the signing details and agree to the contract.' };
    },
    run: async (session, base, data) => {
      const idToken = (await peekSession(session.id))?.idToken;
      await countersignContract(session, base.requestId, data, base.key, idToken);
    },
  });
}

export async function voidRequestAction(
  prev: SigningActionState,
  form: FormData,
): Promise<SigningActionState> {
  return runSigningAction(prev, form, {
    needVersion: false,
    needRequest: true,
    permission: 'contract.send',
    forbiddenMessage: 'Your roles do not include sending contracts.',
    saved: 'Request voided.',
    parse: (base, data) => {
      const parsed = VoidSignatureRequestBodySchema.safeParse({
        reason: field(data, 'reason').trim(),
        expectedVersion: base.expectedVersion,
      });
      return parsed.success
        ? { ok: true, data: parsed.data }
        : { ok: false, error: 'Enter a reason for voiding the request.' };
    },
    run: (session, base, data) =>
      voidSignatureRequest(session, base.requestId, data, base.key).then(() => undefined),
  });
}

export async function remindAction(
  prev: SigningActionState,
  form: FormData,
): Promise<SigningActionState> {
  return runSigningAction(prev, form, {
    needVersion: false,
    needRequest: true,
    permission: 'contract.send',
    forbiddenMessage: 'Your roles do not include sending contracts.',
    saved: 'Reminder sent.',
    parse: () => ({ ok: true, data: undefined }),
    run: (session, base) => remindSignatureRequest(session, base.requestId, base.key),
  });
}

export async function recordSignedCopyAction(
  prev: SigningActionState,
  form: FormData,
): Promise<SigningActionState> {
  return runSigningAction(prev, form, {
    permission: 'contract.sign',
    forbiddenMessage: 'Your roles do not include signing contracts.',
    saved: 'Signed copy recorded.',
    parse: (base, data) => {
      const parsed = RecordSignedCopyBodySchema.safeParse({
        documentId: field(data, 'documentId'),
        signedOn: field(data, 'signedOn'),
        signerNames: field(data, 'signerNames').trim(),
        expectedVersion: base.expectedVersion,
      });
      return parsed.success
        ? { ok: true, data: parsed.data }
        : { ok: false, error: 'Choose a file, date, and the signers’ names.' };
    },
    run: (session, base, data) =>
      recordSignedCopy(session, base.contractId, base.versionId, data, base.key).then(
        () => undefined,
      ),
  });
}
