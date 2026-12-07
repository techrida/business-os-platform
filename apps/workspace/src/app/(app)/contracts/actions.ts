'use server';

import { CreateContractBodySchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { nextKey, keyOf } from '@/components/p2/crm/idempotency';
import { createContract } from '@/lib/api-contracts';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { contractFailure, COMMERCIAL_TYPES } from './_lib/model';

export interface ContractFormState {
  key: string;
  errors: Record<string, string>;
  error?: string;
  reload?: boolean;
}

const FIELD_WORDS: Record<string, string> = {
  title: 'Enter a title.',
  quotationVersionId: 'Choose an accepted quotation.',
  customerId: 'Choose a customer.',
  contractType: 'Choose a contract type.',
};

function value(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === 'string' ? v.trim() : '';
}

/** `POST /v1/contracts`: a draft from an accepted quotation, or from a customer for NDA, SLA and partnership. */
export async function createContractAction(
  _prev: ContractFormState,
  form: FormData,
): Promise<ContractFormState> {
  const session = await requireStaffSession('/contracts');
  const key = keyOf(form);
  const allowed = await getPermissionCheck(session);
  if (!allowed('contract.draft')) {
    return { key, errors: {}, error: 'Your roles do not include drafting contracts.' };
  }

  const contractType = value(form, 'contractType');
  const commercial = (COMMERCIAL_TYPES as readonly string[]).includes(contractType);
  const templateId = value(form, 'templateId');
  const parsed = CreateContractBodySchema.safeParse({
    contractType,
    title: value(form, 'title'),
    ...(commercial
      ? { quotationVersionId: value(form, 'quotationVersionId') }
      : { customerId: value(form, 'customerId') }),
    ...(templateId === '' ? {} : { templateId }),
  });
  if (!parsed.success) {
    const errors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const field = String(issue.path[0] ?? 'form');
      errors[field] ??= FIELD_WORDS[field] ?? issue.message;
    }
    return { key, errors };
  }

  let id: string;
  try {
    id = (await createContract(session, parsed.data, key)).id;
  } catch (err) {
    const f = contractFailure(err, 'create');
    return {
      key: nextKey(err, key),
      errors: f.field === undefined ? {} : { [f.field]: f.message },
      ...(f.field === undefined ? { error: f.message } : {}),
      ...(f.reload ? { reload: true } : {}),
    };
  }
  revalidatePath('/contracts');
  // `redirect` throws, so it stays outside the try block.
  redirect(`/contracts/${encodeURIComponent(id)}?created=1`);
}
