'use server';

import { randomUUID } from 'node:crypto';

import { UpdateContractVersionBodySchema, type ContractDto } from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { nextKey } from '@/components/p2/crm/idempotency';
import { IDEMPOTENCY_KEY } from '@/components/p2/crm/action-helpers';
import {
  discardContractVersion,
  reviseContract,
  submitContractVersion,
  terminateContract,
  updateContractVersion,
} from '@/lib/api-contracts';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import type { Session } from '@/lib/session';

import { clausesFromForm, contractFailure, type ContractOp } from '../_lib/model';

/**
 * The contract page's commands. Each form carries an Idempotency-Key the page generated once per render and the
 * `version` of the row the person looked at, so a stale click is refused (409) instead of acting on old information.
 */
export interface ContractActionState {
  /** The key the next submit will use: new after a final refusal, kept after an unknown outcome. */
  key: string;
  error?: string;
  /** The page is out of date: offer a reload. */
  reload?: boolean;
  /** One line of what happened, shown as status text. */
  saved?: string;
  /** The API accepted the request (dialogs). */
  done?: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OUT_OF_DATE = 'This page is out of date. Reload it and try again.';
const NO_ROLE = 'Your roles do not include this action on contracts.';

function text(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === 'string' ? v : '';
}

interface Ctx {
  session: Session;
  contractId: string;
  versionId: string;
  expectedVersion: number;
  key: string;
  form: FormData;
}

/**
 * What every action does: check the ids and the version, take the page's key, check the permission, call the API once.
 * Input that cannot be right never reaches the API, so the key is still unused.
 */
async function run(
  prev: ContractActionState,
  form: FormData,
  options: {
    permission: string;
    op: ContractOp;
    needsVersionId: boolean;
    send: (ctx: Ctx) => Promise<ContractDto>;
    success: (dto: ContractDto, ctx: Ctx) => ContractActionState;
  },
): Promise<ContractActionState> {
  const contractId = text(form, 'contractId');
  const versionId = text(form, 'versionId');
  const rawVersion = text(form, 'expectedVersion');
  const expectedVersion = Number(rawVersion);
  if (
    !UUID.test(contractId) ||
    (options.needsVersionId && !UUID.test(versionId)) ||
    rawVersion === '' ||
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 1
  ) {
    return { key: prev.key, error: OUT_OF_DATE, reload: true };
  }
  const session = await requireStaffSession(`/contracts/${contractId}`);
  const submitted = text(form, 'idempotencyKey');
  const key = IDEMPOTENCY_KEY.test(submitted) ? submitted : randomUUID();
  const allowed = await getPermissionCheck(session);
  if (!allowed(options.permission)) return { key, error: NO_ROLE };

  const ctx: Ctx = { session, contractId, versionId, expectedVersion, key, form };
  let dto: ContractDto;
  try {
    dto = await options.send(ctx);
  } catch (err) {
    const failure = contractFailure(err, options.op);
    return {
      key: nextKey(err, key),
      error: failure.message,
      ...(failure.reload ? { reload: true } : {}),
    };
  }
  return options.success(dto, ctx);
}

/** `PATCH /v1/contracts/:id/versions/:vid`: the clause titles and texts of a draft or returned version. */
export async function saveClausesAction(
  prev: ContractActionState,
  form: FormData,
): Promise<ContractActionState> {
  return run(prev, form, {
    permission: 'contract.draft',
    op: 'save',
    needsVersionId: true,
    send: (c) => {
      const parsed = UpdateContractVersionBodySchema.safeParse({
        clauses: clausesFromForm(c.form),
        expectedVersion: c.expectedVersion,
      });
      if (!parsed.success) {
        // A clause the form should never produce (empty title, no clauses): the page is not what the API expects.
        throw Object.assign(new Error('invalid clauses'), { status: 400, body: undefined });
      }
      return updateContractVersion(c.session, c.contractId, c.versionId, parsed.data, c.key);
    },
    success: (_dto, c) => {
      revalidatePath(`/contracts/${c.contractId}`);
      return { key: randomUUID(), saved: 'Saved.' };
    },
  });
}

/** `POST /v1/contracts/:id/versions/:vid/submit`: approved at once, or sent to Management (and the Founder). */
export async function submitContractAction(
  prev: ContractActionState,
  form: FormData,
): Promise<ContractActionState> {
  return run(prev, form, {
    permission: 'contract.submit',
    op: 'submit',
    needsVersionId: true,
    send: (c) =>
      submitContractVersion(
        c.session,
        c.contractId,
        c.versionId,
        { expectedVersion: c.expectedVersion },
        c.key,
      ),
    success: (dto, c) => {
      revalidatePath(`/contracts/${c.contractId}`);
      revalidatePath('/contracts');
      return {
        key: randomUUID(),
        saved: dto.currentVersion.status === 'approved' ? 'Approved.' : 'Sent for approval.',
      };
    },
  });
}

/** `POST /v1/contracts/:id/versions/:vid/discard`: then back to the list. */
export async function discardContractAction(
  prev: ContractActionState,
  form: FormData,
): Promise<ContractActionState> {
  const state = await run(prev, form, {
    permission: 'contract.draft',
    op: 'discard',
    needsVersionId: true,
    send: (c) =>
      discardContractVersion(
        c.session,
        c.contractId,
        c.versionId,
        { expectedVersion: c.expectedVersion },
        c.key,
      ),
    success: (_dto, c) => ({ key: c.key, done: true }),
  });
  if (state.done !== true) return state;
  revalidatePath('/contracts');
  // `redirect` throws, so it stays outside the try block.
  redirect('/contracts');
}

/** `POST /v1/contracts/:id/revise`: a new draft version made from the current one. */
export async function reviseContractAction(
  prev: ContractActionState,
  form: FormData,
): Promise<ContractActionState> {
  return run(prev, form, {
    permission: 'contract.draft',
    op: 'revise',
    needsVersionId: false,
    send: (c) =>
      reviseContract(
        c.session,
        c.contractId,
        { reason: text(c.form, 'reason').trim(), expectedVersion: c.expectedVersion },
        c.key,
      ),
    success: (_dto, c) => {
      revalidatePath(`/contracts/${c.contractId}`);
      return { key: c.key, done: true };
    },
  });
}

/** `POST /v1/contracts/:id/terminate`: the contract ends now. */
export async function terminateContractAction(
  prev: ContractActionState,
  form: FormData,
): Promise<ContractActionState> {
  return run(prev, form, {
    permission: 'contract.terminate',
    op: 'terminate',
    needsVersionId: false,
    send: (c) =>
      terminateContract(
        c.session,
        c.contractId,
        { reason: text(c.form, 'reason').trim(), expectedVersion: c.expectedVersion },
        c.key,
      ),
    success: (_dto, c) => {
      revalidatePath(`/contracts/${c.contractId}`);
      revalidatePath('/contracts');
      return { key: c.key, done: true };
    },
  });
}
