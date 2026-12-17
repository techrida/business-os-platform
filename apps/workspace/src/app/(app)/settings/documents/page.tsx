import {
  CompanyProfileSchema,
  DEFAULT_DOCUMENT_STYLE,
  DOCUMENT_LAYOUT_LABELS,
  DocumentStyleSchema,
  PRESET_BRAND_COLOURS,
} from '@bos/contracts';
import type { Metadata } from 'next';

import { isDefaultValue } from '@/components/settings/default-value';
import { DocumentStyleForm } from '@/components/settings/documents/document-style-form';
import { SignatureCard } from '@/components/settings/documents/signature-card';
import { ResetToDefaultButton } from '@/components/settings/reset-to-default';
import { Page, PageHeader } from '@/components/ui/page';
import { getSetting } from '@/lib/api-admin';
import { getPermissionCheck } from '@/lib/live-permissions';
import type { Session } from '@/lib/session';

import { BackToSettings } from '../_components/back-link';
import { loadFields } from '../_components/load-fields';
import { SettingCard } from '../_components/setting-card';
import { SettingsForm } from '../_components/settings-form';
import styles from '../_components/settings.module.css';
import admin from '../admin.module.css';
import { requireSection } from '../guard';
import { section } from '../section';
import { SectionError } from '../ui';
import { previewsAction, saveDocumentStyleAction } from './actions';
import { loadPreviews } from './previews';

export const metadata: Metadata = { title: 'Document templates · Business OS' };

const DEFAULT_STYLE_TEXT = `${DOCUMENT_LAYOUT_LABELS[DEFAULT_DOCUMENT_STYLE.layout].name}, ${
  PRESET_BRAND_COLOURS.find((preset) => preset.hex === DEFAULT_DOCUMENT_STYLE.primaryColour)
    ?.name ?? DEFAULT_DOCUMENT_STYLE.primaryColour
}`;

export default async function DocumentsSettingsPage() {
  const session = await requireSection('documents');
  const can = await getPermissionCheck(session);
  // Whether uploads are scanned is a company setting: only a settings writer reads or changes it (X-C11).
  const canChangeScan = can('admin.settings.write');
  const [loaded, signature, scanFields] = await Promise.all([
    loadStyle(session),
    section('view the signature', async () => {
      const current = await getSetting(session, 'entity.profile');
      const parsed = CompanyProfileSchema.safeParse(current.value);
      return { documentId: parsed.success ? parsed.data.signatureDocumentId : null };
    }),
    canChangeScan ? loadFields(session, ['documents.scan_enabled']) : Promise.resolve(null),
  ]);

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader
        title="Document templates"
        description="Changes apply to new documents and drafts. Documents already sent keep the look they were sent with."
      />
      <div className={`${styles.column} ${styles.narrow}`}>
        {loaded.ok ? (
          <DocumentStyleForm
            // Keyed on the saved style, so an undo remounts the form with fresh values.
            key={`${loaded.data.style.layout}:${loaded.data.style.primaryColour}`}
            initial={loaded.data.style}
            initialPreviews={loaded.data.previews}
            saveAction={saveDocumentStyleAction}
            previewsAction={previewsAction}
            actions={
              <ResetToDefaultButton
                section="documents"
                settingKey="document.style"
                label="Document style"
                isDefault={loaded.data.isDefault}
                loadedVersion={loaded.data.version}
                defaultText={DEFAULT_STYLE_TEXT}
              />
            }
          />
        ) : (
          <SectionError message={loaded.message} />
        )}
        {signature.ok ? (
          <SignatureCard organisationId={session.orgId} documentId={signature.data.documentId} />
        ) : (
          <SectionError message={signature.message} />
        )}
      </div>
      {scanFields === null ? null : (
        <div className={`${styles.column} ${styles.narrow}`}>
          {scanFields.ok ? (
            <SettingsForm section="documents" fields={scanFields.data}>
              <SettingCard
                title="Virus scanning"
                description="Check every uploaded file for viruses before anyone can open it."
                fields={scanFields.data}
              />
            </SettingsForm>
          ) : (
            <SectionError message={scanFields.message} />
          )}
        </div>
      )}
    </Page>
  );
}

function loadStyle(session: Session) {
  return section('view the document style', async () => {
    const current = await getSetting(session, 'document.style');
    // A stored value this screen cannot read falls back to the built-in default, as the API does.
    const parsed = DocumentStyleSchema.safeParse(current.value);
    const style = parsed.success ? parsed.data : DEFAULT_DOCUMENT_STYLE;
    // loadPreviews never rejects: a layout that cannot be drawn becomes a placeholder card.
    return {
      style,
      // A stored value this screen cannot read is not the default: the undo icon stays available.
      isDefault: isDefaultValue('document.style', current.value),
      // Sent back with a reset, so a screen that is out of date cannot overwrite a newer save.
      version: current.version,
      previews: await loadPreviews(session, style.primaryColour),
    };
  });
}
