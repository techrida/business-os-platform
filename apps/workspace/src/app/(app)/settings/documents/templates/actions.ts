'use server';

import {
  type ContractType,
  type DocumentLayout,
  type DocumentTemplateDto,
  type DocumentTemplateType,
  type TemplateBlock,
  type TemplateSignatureBlock,
} from '@bos/contracts';
import type { TemplateAction } from '@/lib/api-templates';

import { requireSection } from '../../guard';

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

export async function createTemplateAction(
  _input: TemplateDraft & {
    documentType: DocumentTemplateType;
    contractType: ContractType | null;
    copiedFromId: string | null;
  },
): Promise<TemplateResult> {
  await requireSection('commercial.templates');
  throw new Error('not implemented');
}

export async function saveTemplateAction(
  _id: string,
  _expectedVersion: number,
  _input: TemplateDraft,
): Promise<TemplateResult> {
  await requireSection('commercial.templates');
  throw new Error('not implemented');
}

export async function templateStepAction(
  _id: string,
  _expectedVersion: number,
  _action: TemplateAction,
): Promise<TemplateResult> {
  await requireSection('commercial.templates');
  throw new Error('not implemented');
}

export async function discardTemplateAction(
  _id: string,
  _expectedVersion: number,
): Promise<{ ok: true } | { ok: false; message: string }> {
  await requireSection('commercial.templates');
  throw new Error('not implemented');
}
