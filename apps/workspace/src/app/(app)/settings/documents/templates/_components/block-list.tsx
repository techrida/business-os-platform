'use client';

import type { DocumentTemplateType, MergeField, TemplateBlock } from '@bos/contracts';

import { Field, Input, Textarea } from '@/components/ui/field';

import { InsertFieldMenu } from './insert-field-menu';
import { QUOTATION_BLOCK_NAMES } from './labels';

export function BlockList({
  blocks,
  fields,
  disabled,
}: {
  documentType: DocumentTemplateType;
  blocks: readonly TemplateBlock[];
  fields: readonly MergeField[];
  badFields: readonly string[];
  disabled: boolean;
  onChange: (blocks: TemplateBlock[]) => void;
}) {
  return (
    <ol aria-label="Blocks">
      {blocks.map((block) => (
        <li key={block.key} data-key={block.key}>
          <fieldset>
            <legend>{block.title.trim() || QUOTATION_BLOCK_NAMES[block.key] || block.key}</legend>
            <Field label="Title">
              {(control) => <Input {...control} value={block.title} readOnly disabled={disabled} />}
            </Field>
            <Field label="Body">
              {(control) => (
                <Textarea {...control} value={block.body} readOnly disabled={disabled} />
              )}
            </Field>
            <InsertFieldMenu fields={fields} onInsert={() => undefined} disabled={disabled} />
          </fieldset>
        </li>
      ))}
    </ol>
  );
}
