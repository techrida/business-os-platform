'use client';

import {
  CONTRACT_TYPES,
  type ContractType,
  type DocumentTemplateDto,
  type DocumentTemplateType,
  type MergeField,
} from '@bos/contracts';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type JSX } from 'react';

import { leaveAction } from '@/components/p2/quote-builder/leave-link';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/field';
import { PageHeader } from '@/components/ui/page';

import {
  createTemplateAction,
  discardTemplateAction,
  saveTemplateAction,
  templateStepAction,
  type TemplateDraft,
  type TemplateResult,
} from '../actions';
import { BlockList } from './block-list';
import { CONTRACT_TYPE_LABELS, STATUS_LABELS, STATUS_TONES } from './labels';
import { TemplatePreview } from './template-preview';
import styles from './templates.module.css';

type EditorValues = TemplateDraft & {
  contractType: ContractType | null;
  copiedFromId: string | null;
};

export interface TemplateEditorProps {
  mode: 'create' | 'edit';
  documentType: DocumentTemplateType;
  initial: EditorValues;
  fields: readonly MergeField[];
  /** null in create mode. */
  template: DocumentTemplateDto | null;
  canConfirmWording: boolean;
}

type Message = { tone: 'error' | 'success'; text: string; stale?: boolean };

/** What a save sends and what "unsaved changes" compares. */
const draftOf = (v: EditorValues) => ({
  name: v.name,
  layout: v.layout,
  blocks: v.blocks,
  signatureBlock: v.signatureBlock,
  contractType: v.contractType,
});
const savedOf = (v: EditorValues) => JSON.stringify(draftOf(v));
const toDraft = ({ name, layout, blocks, signatureBlock }: EditorValues): TemplateDraft => ({
  name,
  layout,
  blocks,
  signatureBlock,
});

/**
 * Settings > Templates editor. A draft (or a new template) is editable; a published or retired one is read only and
 * offers only the status steps. The printed layout comes from Settings > Documents (R-84), so the editor keeps the
 * template's stored layout as it is.
 */
export function TemplateEditor({
  mode,
  documentType,
  initial,
  fields,
  template,
  canConfirmWording,
}: TemplateEditorProps): JSX.Element {
  const router = useRouter();
  const [values, setValues] = useState(initial);
  const [saved, setSaved] = useState<string | null>(mode === 'create' ? null : savedOf(initial));
  const [current, setCurrent] = useState(template);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const [badFields, setBadFields] = useState<string[]>([]);
  const [leaveHref, setLeaveHref] = useState<string | null>(null);
  const leaving = useRef(false);

  // Reload (router.refresh) and revalidation send the template again. A newer version than the one held here is
  // someone else's save: take it, with its wording. The same or an older version changes nothing.
  const [seen, setSeen] = useState(template);
  if (template !== seen) {
    setSeen(template);
    if (template !== null && (current === null || template.version > current.version)) {
      setCurrent(template);
      setValues(initial);
      setSaved(savedOf(initial));
      setMessage(null);
      setBadFields([]);
    }
  }

  const editable = mode === 'create' || current?.status === 'draft';
  const dirty = editable && (saved === null ? true : savedOf(values) !== saved);
  const locked = !editable || pending;

  // ---- Leaving with unsaved edits (as the quote builder) -------------------------------------
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (leaving.current) return;
      e.preventDefault();
    };
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const a = (e.target as Element | null)?.closest?.('a[href]');
      if (
        !a ||
        a.getAttribute('target') === '_blank' ||
        a.hasAttribute('download') ||
        a.getAttribute('href')?.startsWith('#')
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      setLeaveHref((a as HTMLAnchorElement).href);
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, [dirty]);

  function leaveTo(href: string) {
    leaving.current = true;
    const action = leaveAction(href, window.location.href);
    if (action.kind === 'push') router.push(action.path);
    else window.location.assign(action.href);
  }

  // ---- Actions ---------------------------------------------------------------------------------
  async function run(
    work: () => Promise<TemplateResult>,
    success: string,
    after?: (t: DocumentTemplateDto) => void,
  ): Promise<boolean> {
    setPending(true);
    try {
      const result = await work();
      if (!result.ok) {
        setMessage({
          tone: 'error',
          text: result.message,
          ...(result.stale ? { stale: true } : {}),
        });
        setBadFields(result.fields ?? []);
        return false;
      }
      setBadFields([]);
      setCurrent(result.template);
      setMessage({ tone: 'success', text: success });
      after?.(result.template);
      return true;
    } finally {
      setPending(false);
    }
  }

  const save = () =>
    mode === 'create' || current === null
      ? run(
          () =>
            createTemplateAction({
              ...toDraft(values),
              documentType,
              contractType: values.contractType,
              copiedFromId: values.copiedFromId,
            }),
          'Draft saved.',
          (t) => {
            leaving.current = true;
            router.replace(`/settings/documents/templates/${t.id}`);
          },
        )
      : run(
          () => saveTemplateAction(current.id, current.version, toDraft(values)),
          'Draft saved.',
          () => setSaved(savedOf(values)),
        );

  const step = (
    action: 'publish' | 'set-default' | 'retire' | 'confirm-wording',
    success: string,
  ) =>
    current === null
      ? Promise.resolve(false)
      : run(() => templateStepAction(current.id, current.version, action), success);

  async function discard(): Promise<boolean> {
    if (current === null) return false;
    setPending(true);
    try {
      const result = await discardTemplateAction(current.id, current.version);
      if (!result.ok) {
        setMessage({ tone: 'error', text: result.message });
        return false;
      }
      leaving.current = true;
      router.push(`/settings/documents/templates?documentType=${documentType}`);
      return true;
    } finally {
      setPending(false);
    }
  }

  const sig = values.signatureBlock;
  const setSig = (patch: Partial<typeof sig>) =>
    setValues({ ...values, signatureBlock: { ...sig, ...patch } });
  const draftStatus = mode === 'edit' && current?.status === 'draft';
  const publishedOther = current?.status === 'published' && !current.isDefault;

  return (
    <div className={styles.editor}>
      <ConfirmDialog
        open={leaveHref !== null}
        onOpenChange={(next) => {
          if (!next) setLeaveHref(null);
        }}
        title="Leave without saving?"
        description="You have unsaved changes to this template. They will be lost if you leave."
        confirmLabel="Leave"
        cancelLabel="Keep editing"
        destructive
        onConfirm={() => {
          if (leaveHref !== null) leaveTo(leaveHref);
        }}
      />
      <PageHeader
        title={values.name.trim() || 'New template'}
        status={
          <span className={styles.badges}>
            {current ? (
              <Badge tone={STATUS_TONES[current.status]}>{STATUS_LABELS[current.status]}</Badge>
            ) : (
              <Badge tone="neutral">Draft</Badge>
            )}
            {current?.isDefault ? <Badge tone="success">Default</Badge> : null}
            {current?.documentType === 'contract' && current.wordingConfirmedAt === null ? (
              <Badge tone="warning">Draft wording</Badge>
            ) : null}
          </span>
        }
      />
      {editable ? null : (
        <p className={styles.muted}>
          Published templates cannot be changed. Start a new template to change the wording.
        </p>
      )}
      {message ? (
        <Alert
          tone={message.tone}
          role={message.tone === 'error' ? 'alert' : 'status'}
          actions={
            message.stale ? (
              <Button variant="tertiary" onClick={() => router.refresh()}>
                Reload
              </Button>
            ) : undefined
          }
        >
          {message.text}
        </Alert>
      ) : null}

      <Field label="Name">
        {(control) => (
          <Input
            {...control}
            name="name"
            value={values.name}
            maxLength={120}
            required
            disabled={locked}
            onChange={(e) => setValues({ ...values, name: e.target.value })}
          />
        )}
      </Field>

      {documentType === 'contract' ? (
        <Field label="Type">
          {(control) => (
            <Select
              {...control}
              name="contractType"
              value={values.contractType ?? CONTRACT_TYPES[0]}
              disabled={locked || mode !== 'create'}
              onChange={(e) =>
                setValues({ ...values, contractType: e.target.value as ContractType })
              }
              options={CONTRACT_TYPES.map((t) => ({ value: t, label: CONTRACT_TYPE_LABELS[t] }))}
            />
          )}
        </Field>
      ) : null}

      <div className={styles.section}>
        <h2 className={styles.sectionTitle}>Blocks</h2>
        <BlockList
          documentType={documentType}
          blocks={values.blocks}
          fields={fields}
          badFields={badFields}
          disabled={locked}
          onChange={(blocks) => setValues({ ...values, blocks })}
        />
      </div>

      <fieldset className={styles.signature}>
        <legend className={styles.sectionTitle}>Signature block</legend>
        <Field label="Company signatory label">
          {(control) => (
            <Input
              {...control}
              value={sig.companySignatoryLabel}
              maxLength={120}
              disabled={locked}
              onChange={(e) => setSig({ companySignatoryLabel: e.target.value })}
            />
          )}
        </Field>
        <Field label="Customer acceptance label">
          {(control) => (
            <Input
              {...control}
              value={sig.customerAcceptanceLabel}
              maxLength={120}
              disabled={locked}
              onChange={(e) => setSig({ customerAcceptanceLabel: e.target.value })}
            />
          )}
        </Field>
        <label className={styles.check}>
          <Checkbox
            checked={sig.showDate}
            disabled={locked}
            onCheckedChange={(showDate) => setSig({ showDate })}
          />
          Show a date line
        </label>
        <label className={styles.check}>
          <Checkbox
            checked={sig.showStamp}
            disabled={locked}
            onCheckedChange={(showStamp) => setSig({ showStamp })}
          />
          Show a stamp box
        </label>
      </fieldset>

      <div className={styles.footer}>
        <TemplatePreview
          body={{
            documentType,
            contractType: values.contractType,
            layout: values.layout,
            blocks: values.blocks,
            signatureBlock: values.signatureBlock,
          }}
          trigger={
            <Button variant="secondary" disabled={pending}>
              Preview
            </Button>
          }
        />
        {editable ? (
          <Button disabled={pending} onClick={() => void save()}>
            Save draft
          </Button>
        ) : null}
        {draftStatus ? (
          <Button
            variant="secondary"
            disabled={pending}
            disabledReason={dirty ? 'Save the draft before publishing.' : undefined}
            onClick={() => void step('publish', 'Template published.')}
          >
            Publish
          </Button>
        ) : null}
        {publishedOther ? (
          <Button
            variant="secondary"
            disabled={pending}
            onClick={() => void step('set-default', 'This template is now the default.')}
          >
            Set as default
          </Button>
        ) : null}
        {canConfirmWording &&
        current?.documentType === 'contract' &&
        current.status === 'published' &&
        current.wordingConfirmedAt === null ? (
          <ConfirmDialog
            trigger={
              <Button variant="secondary" disabled={pending}>
                Confirm wording
              </Button>
            }
            title="Confirm the wording of this template?"
            description="Contracts made from it can then be signed in the app. Confirm only wording your lawyer has approved."
            confirmLabel="Confirm wording"
            onConfirm={() => step('confirm-wording', 'Wording confirmed.')}
          />
        ) : null}
        {publishedOther ? (
          <ConfirmDialog
            trigger={
              <Button variant="ghost" disabled={pending}>
                Retire
              </Button>
            }
            title="Retire this template?"
            description="It can no longer be set as the default. Quotations that already printed with it keep it."
            confirmLabel="Retire"
            destructive
            onConfirm={() => step('retire', 'Template retired.')}
          />
        ) : null}
        {draftStatus ? (
          <ConfirmDialog
            trigger={
              <Button variant="ghost" disabled={pending}>
                Discard draft
              </Button>
            }
            title="Discard this draft?"
            description="The draft template is deleted. This cannot be undone."
            confirmLabel="Discard draft"
            destructive
            onConfirm={discard}
          />
        ) : null}
      </div>
    </div>
  );
}
