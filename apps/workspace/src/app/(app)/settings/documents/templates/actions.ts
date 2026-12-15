'use server';

import {
  CreateDocumentTemplateBodySchema,
  TemplateActionBodySchema,
  UpdateDocumentTemplateBodySchema,
  type ContractType,
  type DocumentLayout,
  type DocumentTemplateDto,
  type DocumentTemplateType,
  type TemplateBlock,
  type TemplateSignatureBlock,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import { ApiError } from '@/lib/api';
import {
  createDocumentTemplate,
  discardDocumentTemplate,
  documentTemplateAction,
  updateDocumentTemplate,
  type TemplateAction,
} from '@/lib/api-templates';

import { describeError } from '../../admin-errors';
import { requireSection } from '../../guard';
import { unknownFieldKeys, unknownFieldsMessage } from './_components/labels';

// Each action is its own request, so the section permission is checked here as well as on the page. The guard
// redirects (throws), so it stays outside every try block. The API checks templates.manage again.

export type TemplateDraft = {
  name: string;
  layout: DocumentLayout;
  blocks: TemplateBlock[];
  signatureBlock: TemplateSignatureBlock;
};
export type TemplateResult =
  | { ok: true; template: DocumentTemplateDto }
  | { ok: false; message: string; fields?: string[]; stale?: boolean };

const INVALID = 'Some fields need attention before this can be saved.';

export async function createTemplateAction(
  input: TemplateDraft & {
    documentType: DocumentTemplateType;
    contractType: ContractType | null;
    copiedFromId: string | null;
  },
): Promise<TemplateResult> {
  const session = await requireSection('commercial.templates');
  const { copiedFromId, ...rest } = input;
  const parsed = CreateDocumentTemplateBodySchema.safeParse(
    copiedFromId === null ? rest : { ...rest, copiedFromId },
  );
  if (!parsed.success) return { ok: false, message: INVALID };
  try {
    const template = await createDocumentTemplate(session, parsed.data);
    revalidatePath('/settings/documents/templates');
    return { ok: true, template };
  } catch (error) {
    return failure(error);
  }
}

export async function saveTemplateAction(
  id: string,
  expectedVersion: number,
  input: TemplateDraft,
): Promise<TemplateResult> {
  const session = await requireSection('commercial.templates');
  const parsed = UpdateDocumentTemplateBodySchema.safeParse({ ...input, expectedVersion });
  if (!parsed.success) return { ok: false, message: INVALID };
  try {
    const template = await updateDocumentTemplate(session, id, parsed.data);
    revalidatePath('/settings/documents/templates');
    return { ok: true, template };
  } catch (error) {
    return failure(error);
  }
}

export async function templateStepAction(
  id: string,
  expectedVersion: number,
  action: TemplateAction,
): Promise<TemplateResult> {
  const session = await requireSection('commercial.templates');
  const parsed = TemplateActionBodySchema.safeParse({ expectedVersion });
  if (!parsed.success) return { ok: false, message: INVALID };
  // A server action's arguments come from the browser: the type does not hold at runtime, and `action` is a path part.
  if (
    action !== 'publish' &&
    action !== 'set-default' &&
    action !== 'retire' &&
    action !== 'confirm-wording'
  ) {
    return { ok: false, message: INVALID };
  }
  try {
    const template = await documentTemplateAction(session, id, action, parsed.data.expectedVersion);
    revalidatePath('/settings/documents/templates');
    return { ok: true, template };
  } catch (error) {
    return failure(error);
  }
}

export async function discardTemplateAction(
  id: string,
  expectedVersion: number,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const session = await requireSection('commercial.templates');
  const parsed = TemplateActionBodySchema.safeParse({ expectedVersion });
  if (!parsed.success) return { ok: false, message: INVALID };
  try {
    await discardDocumentTemplate(session, id, parsed.data.expectedVersion);
    revalidatePath('/settings/documents/templates');
    return { ok: true };
  } catch (error) {
    const { message } = failure(error);
    return { ok: false, message };
  }
}

function failure(error: unknown): {
  ok: false;
  message: string;
  fields?: string[];
  stale?: boolean;
} {
  const status = error instanceof ApiError ? error.status : 0;
  const body = error instanceof ApiError ? error.body : undefined;
  const envelope = (body as { error?: { code?: unknown; details?: unknown } } | undefined)?.error;
  const code = envelope?.code;
  if (status === 400 && code === 'unknown_merge_field') {
    const fields = unknownFieldKeys(envelope?.details);
    return { ok: false, message: unknownFieldsMessage(fields), fields };
  }
  if (status === 409) {
    if (code === 'template_not_draft') {
      return {
        ok: false,
        message: 'This template is no longer a draft. Reload to see it.',
        stale: true,
      };
    }
    if (code === 'template_is_default') {
      return { ok: false, message: 'Set another template as default before retiring this one.' };
    }
    if (code === 'template_not_published') {
      return { ok: false, message: 'Only a published template can do that.' };
    }
    return {
      ok: false,
      message: 'Someone else changed this template. Reload to see their changes.',
      stale: true,
    };
  }
  return { ok: false, message: describeError(error, 'manage templates') };
}
