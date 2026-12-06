'use client';

import type {
  ContractType,
  DocumentTemplateDto,
  DocumentTemplateType,
  MergeField,
} from '@bos/contracts';
import type { JSX } from 'react';

import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/field';
import { PageHeader } from '@/components/ui/page';

import type { TemplateDraft } from '../actions';
import { BlockList } from './block-list';

export interface TemplateEditorProps {
  mode: 'create' | 'edit';
  documentType: DocumentTemplateType;
  initial: TemplateDraft & { contractType: ContractType | null; copiedFromId: string | null };
  fields: readonly MergeField[];
  /** null in create mode. */
  template: DocumentTemplateDto | null;
}

export function TemplateEditor({
  documentType,
  initial,
  fields,
}: TemplateEditorProps): JSX.Element {
  return (
    <div>
      <PageHeader title={initial.name.trim() || 'New template'} />
      <Field label="Name">
        {(control) => <Input {...control} name="name" defaultValue={initial.name} />}
      </Field>
      <BlockList
        documentType={documentType}
        blocks={initial.blocks}
        fields={fields}
        badFields={[]}
        disabled={false}
        onChange={() => undefined}
      />
      <Button>Save draft</Button>
    </div>
  );
}
