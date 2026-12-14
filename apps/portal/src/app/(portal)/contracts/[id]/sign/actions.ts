'use server';

import {
  DeclineContractBodySchema,
  SignContractBodySchema,
  type SignContractBody,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import {
  apiErrorCode,
  declinePortalContract,
  requestSigningCode,
  signPortalContract,
} from '@/lib/api.contracts';
import { getSession } from '@/lib/session';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SignActionResult = { ok: true } | { ok: false; error: string; reload?: boolean };

function sessionMessage(): { ok: false; error: string } {
  return { ok: false, error: 'Sign in again to continue.' };
}

function messageFor(code: string | null): SignActionResult {
  if (code === 'signing_code_invalid')
    return { ok: false, error: 'The code is wrong. Check the email and try again.' };
  if (code === 'signing_code_expired')
    return { ok: false, error: 'The code has expired. Send a new code.' };
  if (code === 'signing_code_locked')
    return { ok: false, error: 'Too many wrong codes. Send a new code.' };
  if (code === 'signing_code_required') return { ok: false, error: 'Send a code first.' };
  if (code === 'signing_code_too_soon')
    return { ok: false, error: 'Wait a minute before asking for another code.' };
  if (code === 'document_hash_mismatch')
    return {
      ok: false,
      error: 'The contract changed after you opened it. Reload the page and read it again.',
      reload: true,
    };
  if (code === 'not_your_turn' || code === 'signature_request_closed')
    return {
      ok: false,
      error: 'This contract can no longer be signed here. Reload the page.',
      reload: true,
    };
  if (code === 'signing_switched_off')
    return { ok: false, error: 'Signing is not available right now.' };
  if (code === 'invalid_signature_image')
    return { ok: false, error: 'The signature could not be read. Draw it again.' };
  if (code === 'unavailable')
    return { ok: false, error: 'The code could not be sent. Try again in a minute.' };
  return { ok: false, error: 'Something went wrong. Try again.' };
}

export async function requestCodeAction(
  contractId: string,
): Promise<{ ok: true; sentTo: string; expiresAt: string } | { ok: false; error: string }> {
  if (!UUID.test(contractId)) return { ok: false, error: 'Reload the page and try again.' };
  const session = await getSession();
  if (!session) return sessionMessage();
  try {
    const result = await requestSigningCode(session, contractId);
    return { ok: true, ...result };
  } catch (error) {
    const result = messageFor(apiErrorCode(error));
    return { ok: false, error: result.ok ? 'Something went wrong. Try again.' : result.error };
  }
}

export async function signAction(contractId: string, input: unknown): Promise<SignActionResult> {
  if (!UUID.test(contractId)) return { ok: false, error: 'Reload the page and try again.' };
  const session = await getSession();
  if (!session) return sessionMessage();
  const parsed = SignContractBodySchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'Complete the signing details and try again.' };
  try {
    await signPortalContract(session, contractId, parsed.data as SignContractBody);
    revalidatePath('/contracts/' + contractId + '/sign');
    return { ok: true };
  } catch (error) {
    return messageFor(apiErrorCode(error));
  }
}

export async function declineAction(contractId: string, reason: string): Promise<SignActionResult> {
  if (!UUID.test(contractId)) return { ok: false, error: 'Reload the page and try again.' };
  const session = await getSession();
  if (!session) return sessionMessage();
  const parsed = DeclineContractBodySchema.safeParse({ reason });
  if (!parsed.success) return { ok: false, error: 'Enter a reason before declining.' };
  try {
    await declinePortalContract(session, contractId, parsed.data);
    revalidatePath('/contracts/' + contractId + '/sign');
    return { ok: true };
  } catch (error) {
    return messageFor(apiErrorCode(error));
  }
}
