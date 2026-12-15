import {
  DEFAULT_QUOTATION_TEMPLATE_BLOCKS,
  DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
  type DocumentTemplateDto,
  type DocumentTemplateType,
  type MergeFieldList,
} from '@bos/contracts';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { z } from 'zod';

import { Breadcrumb, Page } from '@/components/ui/page';
import { ApiError } from '@/lib/api';
import { getDocumentTemplate, listDocumentTemplates, listMergeFields } from '@/lib/api-templates';
import { getPermissionCheck } from '@/lib/live-permissions';

import admin from '../../../admin.module.css';
import { describeError } from '../../../admin-errors';
import { requireSection } from '../../../guard';
import { section } from '../../../section';
import { SectionError } from '../../../ui';
import { TemplateEditor, type TemplateEditorProps } from '../_components/template-editor';

export const metadata: Metadata = { title: 'Template · Business OS' };

const listHref = (documentType: DocumentTemplateType) =>
  `/settings/documents/templates?documentType=${documentType}`;

/** A new template starts from the type's default published template, else from the built-in blocks. */
function startFrom(
  documentType: DocumentTemplateType,
  start: DocumentTemplateDto | null,
): TemplateEditorProps['initial'] {
  if (start !== null) {
    return {
      name: `Copy of ${start.name}`.slice(0, 120),
      layout: start.layout,
      blocks: start.blocks,
      signatureBlock: start.signatureBlock,
      contractType: start.contractType,
      copiedFromId: start.id,
    };
  }
  return documentType === 'quotation'
    ? {
        name: '',
        layout: 'banded',
        blocks: [...DEFAULT_QUOTATION_TEMPLATE_BLOCKS],
        signatureBlock: DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
        contractType: null,
        copiedFromId: null,
      }
    : {
        name: '',
        layout: 'banded',
        blocks: [{ key: 'block_1', title: '', body: '', shown: true }],
        signatureBlock: DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
        contractType: 'fixed_price',
        copiedFromId: null,
      };
}

export default async function TemplatePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ documentType?: string | string[] }>;
}) {
  const { id } = await params;
  const session = await requireSection(
    'commercial.templates',
    `/settings/documents/templates/${id}`,
  );

  if (id === 'new') {
    const raw = (await searchParams).documentType;
    const documentType: DocumentTemplateType = raw === 'contract' ? 'contract' : 'quotation';
    const loaded = await section('start a template', async () => {
      const [fields, list] = await Promise.all([
        listMergeFields(session, documentType),
        listDocumentTemplates(session, { documentType, status: 'published' }),
      ]);
      return { fields, start: list.find((t) => t.isDefault) ?? null };
    });
    return (
      <Page className={admin.page}>
        <Breadcrumb
          items={[{ label: 'Templates', href: listHref(documentType) }, { label: 'New template' }]}
        />
        {loaded.ok ? (
          <TemplateEditor
            mode="create"
            canConfirmWording={false}
            documentType={documentType}
            initial={startFrom(documentType, loaded.data.start)}
            fields={loaded.data.fields.fields}
            template={null}
          />
        ) : (
          <SectionError message={loaded.message} />
        )}
      </Page>
    );
  }

  if (!z.uuid().safeParse(id).success) notFound();
  // Loaded outside `section`, which turns every failure into a message: a 404 here is a missing page.
  let template: DocumentTemplateDto;
  let fields: MergeFieldList;
  let canConfirmWording: boolean;
  try {
    const [loadedTemplate, allowed] = await Promise.all([
      getDocumentTemplate(session, id),
      getPermissionCheck(session),
    ]);
    template = loadedTemplate;
    fields = await listMergeFields(session, template.documentType);
    canConfirmWording = allowed('contract.sign');
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    return (
      <Page className={admin.page}>
        <SectionError message={describeError(error, 'view the template')} />
      </Page>
    );
  }
  return (
    <Page className={admin.page}>
      <Breadcrumb
        items={[
          { label: 'Templates', href: listHref(template.documentType) },
          { label: template.name },
        ]}
      />
      <TemplateEditor
        mode="edit"
        canConfirmWording={canConfirmWording}
        documentType={template.documentType}
        initial={{
          name: template.name,
          layout: template.layout,
          blocks: template.blocks,
          signatureBlock: template.signatureBlock,
          contractType: template.contractType,
          copiedFromId: template.copiedFromId,
        }}
        fields={fields.fields}
        template={template}
      />
    </Page>
  );
}
