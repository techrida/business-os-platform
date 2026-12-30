'use server';

import { UpdateClientCatalogBodySchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import { updateClientCatalog } from '@/lib/api-client-catalog';

import { fail, ok, type ActionState } from '../action-state';
import { describeError } from '../admin-errors';
import { requireSection } from '../guard';

const PATH = '/settings/client-access-items';

export interface SaveClientAccessItemsInput {
  customerId: string | null;
  useCustomItems: boolean;
  itemIds: string[];
}

/** Saves the organisation default list or one client's override; the API replaces that scope's list atomically. */
export async function saveClientAccessItemsAction(
  input: SaveClientAccessItemsInput,
): Promise<ActionState> {
  const session = await requireSection('client-access-items');
  const parsed = UpdateClientCatalogBodySchema.safeParse({
    ...(input.customerId === null
      ? {}
      : { customerId: input.customerId, useCustomItems: input.useCustomItems }),
    itemIds: input.itemIds,
  });
  if (!parsed.success) return fail('Choose the items from the list and try again.');
  try {
    await updateClientCatalog(session, parsed.data);
  } catch (error) {
    return fail(describeError(error, 'save client access items'));
  }
  revalidatePath(PATH);
  return ok(
    input.customerId === null ? 'Organisation default saved.' : 'Client access list saved.',
  );
}
