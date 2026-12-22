'use client';

import * as Dialog from '@radix-ui/react-dialog';
import { useId, useState, type ReactNode } from 'react';
import { toast } from 'sonner';

import {
  DOC_APPS,
  DOC_MODULES,
  DOC_ROLES,
  DOC_TYPES,
  DocRecordSchema,
  MODULE_LABELS,
  ROLE_LABELS,
  type DocApp,
  type DocModule,
  type DocRecord,
  type DocRole,
  type DocType,
  type ShotSpec,
  type StepItem,
} from '@/lib/docs-schema';

import { AnnotationEditor } from './AnnotationEditor';
import styles from './cms.module.css';
import {
  AlertIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  CrosshairIcon,
  ImageIcon,
  PlusIcon,
  SaveIcon,
  TrashIcon,
} from './icons';
import { MediaLibrary, type MediaAssetItem } from './MediaLibrary';

interface ValidationIssue {
  path: string;
  message: string;
}

function encodeSlugPath(slug: string): string {
  return slug.split('/').map(encodeURIComponent).join('/');
}

function parseListText(text: string): string[] {
  return text
    .split(/\r?\n|,/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function parseLinesOnly(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function moveItem<T>(list: T[], fromIndex: number, toIndex: number): T[] {
  if (toIndex < 0 || toIndex >= list.length || fromIndex === toIndex) return list;
  const copy = [...list];
  const [moved] = copy.splice(fromIndex, 1);
  if (moved === undefined) return list;
  copy.splice(toIndex, 0, moved);
  return copy;
}

function makeEmptyShot(): ShotSpec {
  return {
    id: `shot-${Date.now().toString(36)}`,
    src: '',
    alt: 'Screenshot showing the workflow step',
    width: 1280,
    height: 720,
    spotlightScrim: false,
    annotations: [],
  };
}

interface CollapsibleSectionProps {
  title: string;
  badge?: string;
  defaultOpen?: boolean;
  headerExtra?: ReactNode;
  children: ReactNode;
}

function CollapsibleSection({
  title,
  badge,
  defaultOpen = true,
  headerExtra,
  children,
}: CollapsibleSectionProps) {
  const [open, setOpen] = useState(defaultOpen);
  const panelId = useId();
  return (
    <section className={styles.sectionCard}>
      <div className={styles.sectionHeader}>
        <button
          type="button"
          className={styles.sectionHeaderBtn}
          onClick={() => setOpen((prev) => !prev)}
          aria-expanded={open}
          aria-controls={panelId}
        >
          {open ? <ChevronDownIcon size={16} /> : <ChevronRightIcon size={16} />}
          <span>{title}</span>
          {badge && <span className={`${styles.badge} ${styles.badgeNeutral}`}>{badge}</span>}
        </button>
        {headerExtra}
      </div>
      {open && (
        <div id={panelId} className={styles.sectionBody}>
          {children}
        </div>
      )}
    </section>
  );
}

type AnnotationTarget = { kind: 'anatomy' } | { kind: 'step'; index: number };

type MediaPickerTarget =
  | { kind: 'anatomy' }
  | { kind: 'step'; index: number }
  | { kind: 'demo-webm' }
  | { kind: 'demo-mp4' }
  | { kind: 'demo-poster' };

interface DocEditorFormProps {
  doc: DocRecord;
  isNew: boolean;
  dirty: boolean;
  onChange: (next: DocRecord) => void;
  onSaved: (saved: DocRecord) => void;
  onDeleted: (slug: string) => void;
}

export function DocEditorForm({
  doc,
  isNew,
  dirty,
  onChange,
  onSaved,
  onDeleted,
}: DocEditorFormProps) {
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [previewMarkdown, setPreviewMarkdown] = useState(false);

  const [annotTarget, setAnnotTarget] = useState<AnnotationTarget | null>(null);
  const [mediaTarget, setMediaTarget] = useState<MediaPickerTarget | null>(null);

  const fm = doc.frontmatter;
  const issuePaths = new Set(issues.map((issue) => issue.path));
  const hasFieldError = (path: string) => issuePaths.has(path);

  function updateFrontmatter<K extends keyof DocRecord['frontmatter']>(
    key: K,
    value: DocRecord['frontmatter'][K],
  ) {
    onChange({
      ...doc,
      frontmatter: {
        ...doc.frontmatter,
        [key]: value,
      },
    });
  }

  function clearOptionalFrontmatter(
    key: 'shortTitle' | 'estimatedMinutes' | 'appRoute' | 'sidebarPath',
  ) {
    const nextFm = { ...doc.frontmatter };
    delete nextFm[key];
    onChange({ ...doc, frontmatter: nextFm });
  }

  function toggleRole(role: DocRole) {
    const current = fm.roles;
    if (current.includes(role)) {
      if (current.length <= 1) {
        toast.error('At least one role must be selected.');
        return;
      }
      updateFrontmatter(
        'roles',
        current.filter((r) => r !== role),
      );
    } else {
      updateFrontmatter('roles', [...current, role]);
    }
  }

  async function handleSave() {
    setIssues([]);
    setSaveError(null);

    const parsed = DocRecordSchema.safeParse(doc);
    if (!parsed.success) {
      const nextIssues = parsed.error.issues.map((issue) => ({
        path: issue.path.join('.') || 'root',
        message: issue.message,
      }));
      setIssues(nextIssues);
      toast.error(
        `Validation failed (${nextIssues.length} issue${nextIssues.length === 1 ? '' : 's'}).`,
      );
      return;
    }

    const slug = parsed.data.frontmatter.slug.trim();
    const url = isNew ? '/api/docs-cms/docs' : `/api/docs-cms/docs/${encodeSlugPath(slug)}`;
    const method = isNew ? 'POST' : 'PUT';

    setSaving(true);
    try {
      const response = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed.data),
      });
      const data = (await response.json().catch(() => null)) as {
        doc?: DocRecord;
        error?: string;
        issues?: ValidationIssue[];
      } | null;

      if (!response.ok) {
        if (Array.isArray(data?.issues)) {
          setIssues(data.issues);
        }
        const msg = data?.error ?? `Failed to save document (${response.status}).`;
        setSaveError(msg);
        toast.error(msg);
        return;
      }

      const saved = data?.doc ?? parsed.data;
      onSaved(saved);
      toast.success(`Saved "${saved.frontmatter.title}".`);
    } catch {
      const msg = 'Network error while saving document.';
      setSaveError(msg);
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (isNew) {
      onDeleted(fm.slug);
      setConfirmDeleteOpen(false);
      return;
    }
    setDeleting(true);
    try {
      const response = await fetch(`/api/docs-cms/docs/${encodeSlugPath(fm.slug)}`, {
        method: 'DELETE',
      });
      const data = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) {
        toast.error(data?.error ?? 'Failed to delete document.');
        return;
      }
      toast.success(`Deleted "${fm.slug}".`);
      setConfirmDeleteOpen(false);
      onDeleted(fm.slug);
    } catch {
      toast.error('Network error while deleting document.');
    } finally {
      setDeleting(false);
    }
  }

  function applyMediaSelection(asset: MediaAssetItem) {
    if (!mediaTarget) return;
    if (mediaTarget.kind === 'anatomy') {
      const existing = doc.anatomyShot ?? makeEmptyShot();
      onChange({ ...doc, anatomyShot: { ...existing, src: asset.url } });
    } else if (mediaTarget.kind === 'step') {
      const steps = [...doc.steps];
      const step = steps[mediaTarget.index];
      if (step) {
        const existing = step.shot ?? makeEmptyShot();
        steps[mediaTarget.index] = { ...step, shot: { ...existing, src: asset.url } };
        onChange({ ...doc, steps });
      }
    } else {
      const demo = doc.demo ?? { durationSec: 12, chapters: [] };
      if (mediaTarget.kind === 'demo-webm') {
        onChange({ ...doc, demo: { ...demo, webmSrc: asset.url } });
      } else if (mediaTarget.kind === 'demo-mp4') {
        onChange({ ...doc, demo: { ...demo, mp4Src: asset.url } });
      } else if (mediaTarget.kind === 'demo-poster') {
        onChange({ ...doc, demo: { ...demo, posterSrc: asset.url } });
      }
    }
    setMediaTarget(null);
    toast.success(`Attached ${asset.key}.`);
  }

  const activeAnnotShot: ShotSpec | null =
    annotTarget?.kind === 'anatomy'
      ? (doc.anatomyShot ?? null)
      : annotTarget?.kind === 'step'
        ? (doc.steps[annotTarget.index]?.shot ?? null)
        : null;

  function renderShotEditor(
    shot: ShotSpec | undefined,
    onSetShot: (next: ShotSpec | undefined) => void,
    onOpenAnnot: () => void,
    onOpenPicker: () => void,
    idPrefix: string,
  ) {
    if (!shot) {
      return (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className={`${styles.btnSecondary} ${styles.btnSmall}`}
            onClick={() => onSetShot(makeEmptyShot())}
          >
            <ImageIcon size={14} />
            <span>Attach screenshot</span>
          </button>
        </div>
      );
    }

    return (
      <div className={styles.shotPreviewBox}>
        <div>
          <div className={styles.shotThumbWrap}>
            {shot.src ? (
              <>
                <img src={shot.src} alt={shot.alt} className={styles.shotThumb} />
                {shot.annotations.map((ann) => (
                  <span
                    key={ann.id}
                    className={styles.shotThumbBox}
                    style={{
                      left: `${ann.xPct}%`,
                      top: `${ann.yPct}%`,
                      width: `${ann.wPct}%`,
                      height: `${ann.hPct}%`,
                    }}
                  />
                ))}
              </>
            ) : (
              <div
                style={{
                  width: '100%',
                  height: '100%',
                  display: 'grid',
                  placeItems: 'center',
                  fontSize: 12,
                  color: '#64748b',
                }}
              >
                No image URL
              </div>
            )}
          </div>
          <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`${styles.btnAmber} ${styles.btnSmall}`}
              style={{ flex: 1 }}
              disabled={!shot.src}
              onClick={onOpenAnnot}
            >
              <CrosshairIcon size={13} />
              <span>Annotate ({shot.annotations.length})</span>
            </button>
            <button
              type="button"
              className={`${styles.btnDanger} ${styles.btnSmall} ${styles.btnIcon}`}
              onClick={() => onSetShot(undefined)}
              aria-label="Remove screenshot"
              title="Remove screenshot"
            >
              <TrashIcon size={13} />
            </button>
          </div>
        </div>

        <div style={{ display: 'grid', gap: 10 }}>
          <div className={styles.field}>
            <label htmlFor={`${idPrefix}-src`} className={styles.label}>
              Screenshot URL
            </label>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                id={`${idPrefix}-src`}
                type="text"
                value={shot.src}
                placeholder="/api/docs-media/crm/leads-list.webp"
                onChange={(e) => onSetShot({ ...shot, src: e.target.value })}
                className={`${styles.input} ${styles.inputCompact} ${styles.monoInput}`}
              />
              <button
                type="button"
                className={`${styles.btnSecondary} ${styles.btnSmall}`}
                onClick={onOpenPicker}
              >
                Browse
              </button>
            </div>
          </div>

          <div className={styles.fieldRow2}>
            <div className={styles.field}>
              <label htmlFor={`${idPrefix}-alt`} className={styles.label}>
                Alt text (min 5 chars)
              </label>
              <input
                id={`${idPrefix}-alt`}
                type="text"
                value={shot.alt}
                onChange={(e) => onSetShot({ ...shot, alt: e.target.value })}
                className={`${styles.input} ${styles.inputCompact}`}
              />
            </div>
            <div className={styles.field}>
              <label htmlFor={`${idPrefix}-cap`} className={styles.label}>
                Caption
              </label>
              <input
                id={`${idPrefix}-cap`}
                type="text"
                value={shot.caption ?? ''}
                onChange={(e) => {
                  const val = e.target.value;
                  const next = { ...shot };
                  if (val) {
                    next.caption = val;
                  } else {
                    delete next.caption;
                  }
                  onSetShot(next);
                }}
                className={`${styles.input} ${styles.inputCompact}`}
              />
            </div>
          </div>

          <div className={styles.fieldRow3}>
            <div className={styles.field}>
              <label htmlFor={`${idPrefix}-w`} className={styles.label}>
                Width (px)
              </label>
              <input
                id={`${idPrefix}-w`}
                type="number"
                min={100}
                value={shot.width}
                onChange={(e) =>
                  onSetShot({ ...shot, width: Math.max(1, Number(e.target.value) || 1280) })
                }
                className={`${styles.input} ${styles.inputCompact}`}
              />
            </div>
            <div className={styles.field}>
              <label htmlFor={`${idPrefix}-h`} className={styles.label}>
                Height (px)
              </label>
              <input
                id={`${idPrefix}-h`}
                type="number"
                min={100}
                value={shot.height}
                onChange={(e) =>
                  onSetShot({ ...shot, height: Math.max(1, Number(e.target.value) || 720) })
                }
                className={`${styles.input} ${styles.inputCompact}`}
              />
            </div>
            <div className={styles.field} style={{ alignSelf: 'end', paddingBottom: 6 }}>
              <label htmlFor={`${idPrefix}-scrim`} className={styles.checkboxLabel}>
                <input
                  id={`${idPrefix}-scrim`}
                  type="checkbox"
                  checked={shot.spotlightScrim}
                  onChange={(e) => onSetShot({ ...shot, spotlightScrim: e.target.checked })}
                />
                <span>Spotlight scrim</span>
              </label>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.editorStack}>
      <div className={styles.docHeaderCard}>
        <div className={styles.docHeaderInfo}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <h2 className={styles.docHeaderTitle}>{fm.title || 'Untitled document'}</h2>
            <span
              className={`${styles.badge} ${
                fm.status === 'published' ? styles.badgeSuccess : styles.badgeWarning
              }`}
            >
              {fm.status}
            </span>
            <span className={`${styles.badge} ${styles.badgeInfo}`}>{fm.type}</span>
            {dirty && (
              <span className={`${styles.badge} ${styles.badgeWarning}`}>Unsaved changes</span>
            )}
            {isNew && <span className={`${styles.badge} ${styles.badgeNeutral}`}>New draft</span>}
          </div>
          <span className={styles.labelHint} style={{ fontFamily: 'ui-monospace, monospace' }}>
            /docs/{fm.slug}
          </span>
        </div>

        <div className={styles.docHeaderActions}>
          <button
            type="button"
            className={styles.btnDanger}
            onClick={() => setConfirmDeleteOpen(true)}
            disabled={saving || deleting}
          >
            <TrashIcon size={15} />
            <span>{isNew ? 'Discard' : 'Delete'}</span>
          </button>
          <button
            type="button"
            className={styles.btnPrimary}
            onClick={() => void handleSave()}
            disabled={saving}
          >
            <SaveIcon size={15} />
            <span>{saving ? 'Saving…' : isNew ? 'Create doc' : 'Save changes'}</span>
          </button>
        </div>
      </div>

      {(saveError || issues.length > 0) && (
        <div
          id="doc-editor-errors"
          className={styles.alertError}
          role="alert"
          aria-live="assertive"
          style={{ display: 'grid', gap: 4 }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlertIcon size={16} />
            <strong>{saveError ?? 'Please fix validation errors before saving:'}</strong>
          </div>
          {issues.length > 0 && (
            <ul className={styles.issuesList}>
              {issues.map((issue, idx) => (
                <li key={`${issue.path}-${idx}`}>
                  <strong>{issue.path}</strong>: {issue.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* 1. Frontmatter */}
      <CollapsibleSection title="Frontmatter & Metadata" defaultOpen>
        <div className={styles.fieldRow2}>
          <div className={styles.field}>
            <label htmlFor="fm-slug" className={styles.label}>
              Slug{' '}
              <span className={styles.requiredMark} aria-hidden="true">
                *
              </span>
            </label>
            <input
              id="fm-slug"
              type="text"
              required
              aria-required="true"
              aria-invalid={hasFieldError('frontmatter.slug') ? 'true' : undefined}
              aria-describedby={
                hasFieldError('frontmatter.slug')
                  ? 'fm-slug-hint doc-editor-errors'
                  : 'fm-slug-hint'
              }
              value={fm.slug}
              disabled={!isNew}
              onChange={(e) => updateFrontmatter('slug', e.target.value)}
              placeholder="crm/leads/create-lead"
              className={`${styles.input} ${styles.monoInput}`}
            />
            <span id="fm-slug-hint" className={styles.labelHint}>
              {isNew
                ? 'Lowercase segments separated by /'
                : 'Slug is fixed after creation to preserve links.'}
            </span>
          </div>

          <div className={styles.field}>
            <label htmlFor="fm-title" className={styles.label}>
              Title{' '}
              <span className={styles.requiredMark} aria-hidden="true">
                *
              </span>
            </label>
            <input
              id="fm-title"
              type="text"
              required
              aria-required="true"
              aria-invalid={hasFieldError('frontmatter.title') ? 'true' : undefined}
              aria-describedby={
                hasFieldError('frontmatter.title') ? 'doc-editor-errors' : undefined
              }
              maxLength={100}
              value={fm.title}
              onChange={(e) => updateFrontmatter('title', e.target.value)}
              className={styles.input}
            />
          </div>
        </div>

        <div className={styles.fieldRow2}>
          <div className={styles.field}>
            <label htmlFor="fm-shortTitle" className={styles.label}>
              Short Title
            </label>
            <input
              id="fm-shortTitle"
              type="text"
              maxLength={40}
              value={fm.shortTitle ?? ''}
              onChange={(e) =>
                e.target.value
                  ? updateFrontmatter('shortTitle', e.target.value)
                  : clearOptionalFrontmatter('shortTitle')
              }
              className={styles.input}
              placeholder="Optional sidebar label"
            />
          </div>
          <div className={styles.fieldRow2}>
            <div className={styles.field}>
              <label htmlFor="fm-status" className={styles.label}>
                Status
              </label>
              <select
                id="fm-status"
                value={fm.status}
                onChange={(e) =>
                  updateFrontmatter('status', e.target.value as 'published' | 'draft')
                }
                className={styles.select}
              >
                <option value="published">Published</option>
                <option value="draft">Draft</option>
              </select>
            </div>
            <div className={styles.field}>
              <label htmlFor="fm-mediaStatus" className={styles.label}>
                Media Status
              </label>
              <select
                id="fm-mediaStatus"
                value={fm.mediaStatus}
                onChange={(e) =>
                  updateFrontmatter(
                    'mediaStatus',
                    e.target.value as 'text-only' | 'screenshots' | 'full-media',
                  )
                }
                className={styles.select}
              >
                <option value="text-only">Text only</option>
                <option value="screenshots">Screenshots</option>
                <option value="full-media">Full media</option>
              </select>
            </div>
          </div>
        </div>

        <div className={styles.field}>
          <label htmlFor="fm-description" className={styles.label}>
            Description{' '}
            <span className={styles.requiredMark} aria-hidden="true">
              *
            </span>
            <span id="fm-description-hint" className={styles.labelHint}>
              ({fm.description.length}/220 chars, min 12)
            </span>
          </label>
          <textarea
            id="fm-description"
            required
            aria-required="true"
            aria-invalid={hasFieldError('frontmatter.description') ? 'true' : undefined}
            aria-describedby={
              hasFieldError('frontmatter.description')
                ? 'fm-description-hint doc-editor-errors'
                : 'fm-description-hint'
            }
            maxLength={220}
            value={fm.description}
            onChange={(e) => updateFrontmatter('description', e.target.value)}
            className={styles.textarea}
            style={{ minHeight: 68 }}
          />
        </div>

        <div className={styles.fieldRow3}>
          <div className={styles.field}>
            <label htmlFor="fm-type" className={styles.label}>
              Archetype Type
            </label>
            <select
              id="fm-type"
              value={fm.type}
              onChange={(e) => updateFrontmatter('type', e.target.value as DocType)}
              className={styles.select}
            >
              {DOC_TYPES.map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
          </div>
          <div className={styles.field}>
            <label htmlFor="fm-app" className={styles.label}>
              App
            </label>
            <select
              id="fm-app"
              value={fm.app}
              onChange={(e) => updateFrontmatter('app', e.target.value as DocApp)}
              className={styles.select}
            >
              {DOC_APPS.map((app) => (
                <option key={app} value={app}>
                  {app}
                </option>
              ))}
            </select>
          </div>
          <div className={styles.field}>
            <label htmlFor="fm-module" className={styles.label}>
              Module
            </label>
            <select
              id="fm-module"
              value={fm.module}
              onChange={(e) => updateFrontmatter('module', e.target.value as DocModule)}
              className={styles.select}
            >
              {DOC_MODULES.map((mod) => (
                <option key={mod} value={mod}>
                  {MODULE_LABELS[mod]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <fieldset className={styles.fieldset}>
          <legend className={styles.label}>
            Target Roles{' '}
            <span className={styles.requiredMark} aria-hidden="true">
              *
            </span>
            <span className={styles.labelHint}>({fm.roles.length} selected)</span>
          </legend>
          <div className={styles.roleChipGrid}>
            {DOC_ROLES.map((role) => {
              const selected = fm.roles.includes(role);
              return (
                <button
                  key={role}
                  type="button"
                  aria-pressed={selected}
                  className={`${styles.roleChip} ${selected ? styles.roleChipSelected : ''}`}
                  onClick={() => toggleRole(role)}
                >
                  {ROLE_LABELS[role]}
                </button>
              );
            })}
          </div>
        </fieldset>

        <div className={styles.fieldRow3}>
          <div className={styles.field}>
            <label htmlFor="fm-minutes" className={styles.label}>
              Est. Minutes (1–45)
            </label>
            <input
              id="fm-minutes"
              type="number"
              min={1}
              max={45}
              value={fm.estimatedMinutes ?? ''}
              placeholder="e.g. 4"
              onChange={(e) => {
                const raw = e.target.value.trim();
                if (!raw) {
                  clearOptionalFrontmatter('estimatedMinutes');
                  return;
                }
                const num = Math.round(Number(raw));
                if (Number.isFinite(num)) {
                  updateFrontmatter('estimatedMinutes', num);
                }
              }}
              className={styles.input}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="fm-order" className={styles.label}>
              Sort Order
            </label>
            <input
              id="fm-order"
              type="number"
              value={fm.order}
              onChange={(e) => updateFrontmatter('order', Math.round(Number(e.target.value) || 0))}
              className={styles.input}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="fm-verified" className={styles.label}>
              Last Verified (YYYY-MM-DD)
            </label>
            <input
              id="fm-verified"
              type="text"
              value={fm.lastVerified}
              placeholder="2026-12-21"
              onChange={(e) => updateFrontmatter('lastVerified', e.target.value)}
              className={`${styles.input} ${styles.monoInput}`}
            />
          </div>
        </div>

        <div className={styles.fieldRow2}>
          <div className={styles.field}>
            <label htmlFor="fm-appRoute" className={styles.label}>
              App Route
            </label>
            <input
              id="fm-appRoute"
              type="text"
              value={fm.appRoute ?? ''}
              placeholder="/crm/leads/new"
              onChange={(e) =>
                e.target.value
                  ? updateFrontmatter('appRoute', e.target.value)
                  : clearOptionalFrontmatter('appRoute')
              }
              className={`${styles.input} ${styles.monoInput}`}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="fm-sidebarPath" className={styles.label}>
              Sidebar Path
            </label>
            <input
              id="fm-sidebarPath"
              type="text"
              value={fm.sidebarPath ?? ''}
              placeholder="CRM > Leads"
              onChange={(e) =>
                e.target.value
                  ? updateFrontmatter('sidebarPath', e.target.value)
                  : clearOptionalFrontmatter('sidebarPath')
              }
              className={styles.input}
            />
          </div>
        </div>

        <div className={styles.fieldRow3}>
          <div className={styles.field}>
            <label htmlFor="fm-keywords" className={styles.label}>
              Keywords (comma or line separated)
            </label>
            <textarea
              id="fm-keywords"
              value={fm.keywords.join(', ')}
              onChange={(e) => updateFrontmatter('keywords', parseListText(e.target.value))}
              className={styles.textarea}
              style={{ minHeight: 60 }}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="fm-prerequisites" className={styles.label}>
              Prerequisites (one per line)
            </label>
            <textarea
              id="fm-prerequisites"
              value={fm.prerequisites.join('\n')}
              onChange={(e) => updateFrontmatter('prerequisites', parseLinesOnly(e.target.value))}
              className={styles.textarea}
              style={{ minHeight: 60 }}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="fm-permissions" className={styles.label}>
              Permissions (comma or line)
            </label>
            <textarea
              id="fm-permissions"
              value={fm.permissions.join('\n')}
              onChange={(e) => updateFrontmatter('permissions', parseListText(e.target.value))}
              className={`${styles.textarea} ${styles.monoInput}`}
              style={{ minHeight: 60 }}
            />
          </div>
        </div>
      </CollapsibleSection>

      {/* 2. Steps Builder (How-To) */}
      <CollapsibleSection
        title="Steps Builder"
        badge={`${doc.steps.length}`}
        defaultOpen={fm.type === 'how-to' || doc.steps.length > 0}
        headerExtra={
          <button
            type="button"
            className={`${styles.btnSecondary} ${styles.btnSmall}`}
            onClick={() => {
              const nextStep: StepItem = {
                id: `step-${doc.steps.length + 1}`,
                title: `Step ${doc.steps.length + 1}`,
                summary: 'Describe what to click and fill in.',
                uiTargets: [],
              };
              onChange({ ...doc, steps: [...doc.steps, nextStep] });
            }}
          >
            <PlusIcon size={14} />
            <span>Add step</span>
          </button>
        }
      >
        {doc.steps.length === 0 ? (
          <div className={styles.labelHint}>
            No steps added yet. Add steps for How-To walkthroughs.
          </div>
        ) : (
          <ol className={styles.itemList}>
            {doc.steps.map((step, index) => (
              <li key={`${step.id}-${index}`} className={styles.itemCard}>
                <div className={styles.itemCardHeader}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span className={styles.itemIndexBadge} aria-hidden="true">
                      {index + 1}
                    </span>
                    <strong style={{ fontSize: 14 }}>{step.title || `Step ${index + 1}`}</strong>
                  </div>
                  <div className={styles.itemCardActions}>
                    <button
                      type="button"
                      className={`${styles.btnGhost} ${styles.btnSmall} ${styles.btnIcon}`}
                      disabled={index === 0}
                      aria-label={`Move step ${index + 1} up`}
                      onClick={() =>
                        onChange({ ...doc, steps: moveItem(doc.steps, index, index - 1) })
                      }
                    >
                      <ArrowUpIcon size={14} />
                    </button>
                    <button
                      type="button"
                      className={`${styles.btnGhost} ${styles.btnSmall} ${styles.btnIcon}`}
                      disabled={index === doc.steps.length - 1}
                      aria-label={`Move step ${index + 1} down`}
                      onClick={() =>
                        onChange({ ...doc, steps: moveItem(doc.steps, index, index + 1) })
                      }
                    >
                      <ArrowDownIcon size={14} />
                    </button>
                    <button
                      type="button"
                      className={`${styles.btnDanger} ${styles.btnSmall} ${styles.btnIcon}`}
                      aria-label={`Delete step ${index + 1}`}
                      onClick={() =>
                        onChange({ ...doc, steps: doc.steps.filter((_, i) => i !== index) })
                      }
                    >
                      <TrashIcon size={14} />
                    </button>
                  </div>
                </div>

                <div className={styles.fieldRow2}>
                  <div className={styles.field}>
                    <label htmlFor={`step-${index}-id`} className={styles.label}>
                      Step ID
                    </label>
                    <input
                      id={`step-${index}-id`}
                      type="text"
                      value={step.id}
                      onChange={(e) => {
                        const steps = [...doc.steps];
                        steps[index] = { ...step, id: e.target.value };
                        onChange({ ...doc, steps });
                      }}
                      className={`${styles.input} ${styles.inputCompact} ${styles.monoInput}`}
                    />
                  </div>
                  <div className={styles.field}>
                    <label htmlFor={`step-${index}-title`} className={styles.label}>
                      Step Title
                    </label>
                    <input
                      id={`step-${index}-title`}
                      type="text"
                      maxLength={120}
                      value={step.title}
                      onChange={(e) => {
                        const steps = [...doc.steps];
                        steps[index] = { ...step, title: e.target.value };
                        onChange({ ...doc, steps });
                      }}
                      className={`${styles.input} ${styles.inputCompact}`}
                    />
                  </div>
                </div>

                <div className={styles.field}>
                  <label htmlFor={`step-${index}-summary`} className={styles.label}>
                    Summary
                  </label>
                  <textarea
                    id={`step-${index}-summary`}
                    value={step.summary}
                    onChange={(e) => {
                      const steps = [...doc.steps];
                      steps[index] = { ...step, summary: e.target.value };
                      onChange({ ...doc, steps });
                    }}
                    className={styles.textarea}
                    style={{ minHeight: 62 }}
                  />
                </div>

                <div className={styles.field}>
                  <label htmlFor={`step-${index}-targets`} className={styles.label}>
                    UI Targets (comma separated)
                  </label>
                  <input
                    id={`step-${index}-targets`}
                    type="text"
                    value={step.uiTargets.join(', ')}
                    placeholder="New Lead button, Company Name input, Save"
                    onChange={(e) => {
                      const steps = [...doc.steps];
                      steps[index] = { ...step, uiTargets: parseListText(e.target.value) };
                      onChange({ ...doc, steps });
                    }}
                    className={`${styles.input} ${styles.inputCompact}`}
                  />
                </div>

                {/* Callout */}
                {step.callout ? (
                  <div
                    style={{
                      background: '#ffffff',
                      border: '1px solid #e2e8f0',
                      borderRadius: 8,
                      padding: 10,
                      display: 'grid',
                      gap: 8,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                      }}
                    >
                      <strong style={{ fontSize: 12 }}>Callout</strong>
                      <button
                        type="button"
                        className={`${styles.btnGhost} ${styles.btnSmall}`}
                        aria-label={`Remove callout from step ${index + 1}`}
                        onClick={() => {
                          const steps = [...doc.steps];
                          const updated = { ...step };
                          delete updated.callout;
                          steps[index] = updated;
                          onChange({ ...doc, steps });
                        }}
                      >
                        Remove
                      </button>
                    </div>
                    <div className={styles.fieldRow2}>
                      <select
                        aria-label={`Step ${index + 1} callout tone`}
                        value={step.callout.tone}
                        onChange={(e) => {
                          const steps = [...doc.steps];
                          steps[index] = {
                            ...step,
                            callout: {
                              ...step.callout!,
                              tone: e.target.value as 'info' | 'warning' | 'success' | 'error',
                            },
                          };
                          onChange({ ...doc, steps });
                        }}
                        className={`${styles.select} ${styles.selectCompact}`}
                      >
                        <option value="info">Info</option>
                        <option value="warning">Warning</option>
                        <option value="success">Success</option>
                        <option value="error">Error</option>
                      </select>
                      <input
                        type="text"
                        aria-label={`Step ${index + 1} callout title`}
                        placeholder="Optional callout title"
                        value={step.callout.title ?? ''}
                        onChange={(e) => {
                          const steps = [...doc.steps];
                          const nextCallout = { ...step.callout! };
                          if (e.target.value) {
                            nextCallout.title = e.target.value;
                          } else {
                            delete nextCallout.title;
                          }
                          steps[index] = { ...step, callout: nextCallout };
                          onChange({ ...doc, steps });
                        }}
                        className={`${styles.input} ${styles.inputCompact}`}
                      />
                    </div>
                    <textarea
                      aria-label={`Step ${index + 1} callout body`}
                      placeholder="Callout body"
                      value={step.callout.body}
                      onChange={(e) => {
                        const steps = [...doc.steps];
                        steps[index] = {
                          ...step,
                          callout: { ...step.callout!, body: e.target.value },
                        };
                        onChange({ ...doc, steps });
                      }}
                      className={styles.textarea}
                      style={{ minHeight: 54 }}
                    />
                  </div>
                ) : (
                  <div>
                    <button
                      type="button"
                      className={`${styles.btnGhost} ${styles.btnSmall}`}
                      onClick={() => {
                        const steps = [...doc.steps];
                        steps[index] = {
                          ...step,
                          callout: { tone: 'info', body: 'Important note for this step.' },
                        };
                        onChange({ ...doc, steps });
                      }}
                    >
                      + Add callout
                    </button>
                  </div>
                )}

                {renderShotEditor(
                  step.shot,
                  (nextShot) => {
                    const steps = [...doc.steps];
                    const updated = { ...step };
                    if (nextShot) {
                      updated.shot = nextShot;
                    } else {
                      delete updated.shot;
                    }
                    steps[index] = updated;
                    onChange({ ...doc, steps });
                  },
                  () => setAnnotTarget({ kind: 'step', index }),
                  () => setMediaTarget({ kind: 'step', index }),
                  `step-${index}`,
                )}
              </li>
            ))}
          </ol>
        )}
      </CollapsibleSection>

      {/* 3. Demo & Chapters */}
      <CollapsibleSection
        title="Workflow Demo & Chapters"
        badge={doc.demo ? `${doc.demo.chapters.length} ch` : 'Off'}
        defaultOpen={Boolean(doc.demo)}
        headerExtra={
          doc.demo ? (
            <button
              type="button"
              className={`${styles.btnGhost} ${styles.btnSmall}`}
              onClick={() => {
                const next = { ...doc };
                delete next.demo;
                onChange(next);
              }}
            >
              Remove demo
            </button>
          ) : (
            <button
              type="button"
              className={`${styles.btnSecondary} ${styles.btnSmall}`}
              onClick={() => onChange({ ...doc, demo: { durationSec: 12, chapters: [] } })}
            >
              <PlusIcon size={14} />
              <span>Enable demo</span>
            </button>
          )
        }
      >
        {doc.demo ? (
          <>
            <div className={styles.fieldRow3}>
              <div className={styles.field}>
                <label htmlFor="demo-webm-src" className={styles.label}>
                  WebM Source
                </label>
                <div style={{ display: 'flex', gap: 4 }}>
                  <input
                    id="demo-webm-src"
                    type="text"
                    value={doc.demo.webmSrc ?? ''}
                    placeholder="/api/docs-media/demo.webm"
                    onChange={(e) => {
                      const nextDemo = { ...doc.demo! };
                      if (e.target.value) nextDemo.webmSrc = e.target.value;
                      else delete nextDemo.webmSrc;
                      onChange({ ...doc, demo: nextDemo });
                    }}
                    className={`${styles.input} ${styles.inputCompact} ${styles.monoInput}`}
                  />
                  <button
                    type="button"
                    aria-label="Pick WebM video"
                    className={`${styles.btnSecondary} ${styles.btnSmall}`}
                    onClick={() => setMediaTarget({ kind: 'demo-webm' })}
                  >
                    Pick
                  </button>
                </div>
              </div>
              <div className={styles.field}>
                <label htmlFor="demo-mp4-src" className={styles.label}>
                  MP4 Source
                </label>
                <div style={{ display: 'flex', gap: 4 }}>
                  <input
                    id="demo-mp4-src"
                    type="text"
                    value={doc.demo.mp4Src ?? ''}
                    placeholder="/api/docs-media/demo.mp4"
                    onChange={(e) => {
                      const nextDemo = { ...doc.demo! };
                      if (e.target.value) nextDemo.mp4Src = e.target.value;
                      else delete nextDemo.mp4Src;
                      onChange({ ...doc, demo: nextDemo });
                    }}
                    className={`${styles.input} ${styles.inputCompact} ${styles.monoInput}`}
                  />
                  <button
                    type="button"
                    aria-label="Pick MP4 video"
                    className={`${styles.btnSecondary} ${styles.btnSmall}`}
                    onClick={() => setMediaTarget({ kind: 'demo-mp4' })}
                  >
                    Pick
                  </button>
                </div>
              </div>
              <div className={styles.field}>
                <label htmlFor="demo-poster-src" className={styles.label}>
                  Poster Source
                </label>
                <div style={{ display: 'flex', gap: 4 }}>
                  <input
                    id="demo-poster-src"
                    type="text"
                    value={doc.demo.posterSrc ?? ''}
                    placeholder="/api/docs-media/demo-poster.webp"
                    onChange={(e) => {
                      const nextDemo = { ...doc.demo! };
                      if (e.target.value) nextDemo.posterSrc = e.target.value;
                      else delete nextDemo.posterSrc;
                      onChange({ ...doc, demo: nextDemo });
                    }}
                    className={`${styles.input} ${styles.inputCompact} ${styles.monoInput}`}
                  />
                  <button
                    type="button"
                    aria-label="Pick poster image"
                    className={`${styles.btnSecondary} ${styles.btnSmall}`}
                    onClick={() => setMediaTarget({ kind: 'demo-poster' })}
                  >
                    Pick
                  </button>
                </div>
              </div>
            </div>

            <div className={styles.fieldRow2}>
              <div className={styles.field}>
                <label htmlFor="demo-duration" className={styles.label}>
                  Duration (seconds, 1–60)
                </label>
                <input
                  id="demo-duration"
                  type="number"
                  min={1}
                  max={60}
                  value={doc.demo.durationSec}
                  onChange={(e) =>
                    onChange({
                      ...doc,
                      demo: {
                        ...doc.demo!,
                        durationSec: Math.max(1, Math.min(60, Number(e.target.value) || 12)),
                      },
                    })
                  }
                  className={`${styles.input} ${styles.inputCompact}`}
                />
              </div>
              <div className={styles.field}>
                <label htmlFor="demo-caption" className={styles.label}>
                  Caption
                </label>
                <input
                  id="demo-caption"
                  type="text"
                  value={doc.demo.caption ?? ''}
                  onChange={(e) => {
                    const nextDemo = { ...doc.demo! };
                    if (e.target.value) nextDemo.caption = e.target.value;
                    else delete nextDemo.caption;
                    onChange({ ...doc, demo: nextDemo });
                  }}
                  className={`${styles.input} ${styles.inputCompact}`}
                />
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 13 }}>Demo Chapters ({doc.demo.chapters.length})</strong>
              <button
                type="button"
                className={`${styles.btnSecondary} ${styles.btnSmall}`}
                onClick={() =>
                  onChange({
                    ...doc,
                    demo: {
                      ...doc.demo!,
                      chapters: [
                        ...doc.demo!.chapters,
                        {
                          step: doc.demo!.chapters.length + 1,
                          label: `Chapter ${doc.demo!.chapters.length + 1}`,
                          startSec: 0,
                        },
                      ],
                    },
                  })
                }
              >
                + Add chapter
              </button>
            </div>

            {doc.demo.chapters.map((chapter, idx) => (
              <div key={idx} className={styles.fieldRow3} style={{ alignItems: 'end' }}>
                <div className={styles.field}>
                  <label htmlFor={`demo-ch-${idx}-step`} className={styles.label}>
                    Step #
                  </label>
                  <input
                    id={`demo-ch-${idx}-step`}
                    type="number"
                    min={1}
                    value={chapter.step}
                    onChange={(e) => {
                      const chapters = [...doc.demo!.chapters];
                      chapters[idx] = {
                        ...chapter,
                        step: Math.max(1, Number(e.target.value) || 1),
                      };
                      onChange({ ...doc, demo: { ...doc.demo!, chapters } });
                    }}
                    className={`${styles.input} ${styles.inputCompact}`}
                  />
                </div>
                <div className={styles.field}>
                  <label htmlFor={`demo-ch-${idx}-label`} className={styles.label}>
                    Label
                  </label>
                  <input
                    id={`demo-ch-${idx}-label`}
                    type="text"
                    maxLength={48}
                    value={chapter.label}
                    onChange={(e) => {
                      const chapters = [...doc.demo!.chapters];
                      chapters[idx] = { ...chapter, label: e.target.value };
                      onChange({ ...doc, demo: { ...doc.demo!, chapters } });
                    }}
                    className={`${styles.input} ${styles.inputCompact}`}
                  />
                </div>
                <div style={{ display: 'flex', gap: 6, alignItems: 'end' }}>
                  <div className={styles.field} style={{ flex: 1 }}>
                    <label htmlFor={`demo-ch-${idx}-start`} className={styles.label}>
                      Start (s)
                    </label>
                    <input
                      id={`demo-ch-${idx}-start`}
                      type="number"
                      min={0}
                      step="0.5"
                      value={chapter.startSec}
                      onChange={(e) => {
                        const chapters = [...doc.demo!.chapters];
                        chapters[idx] = {
                          ...chapter,
                          startSec: Math.max(0, Number(e.target.value) || 0),
                        };
                        onChange({ ...doc, demo: { ...doc.demo!, chapters } });
                      }}
                      className={`${styles.input} ${styles.inputCompact}`}
                    />
                  </div>
                  <button
                    type="button"
                    className={`${styles.btnDanger} ${styles.btnSmall} ${styles.btnIcon}`}
                    style={{ height: 34, width: 34 }}
                    aria-label={`Remove chapter ${idx + 1}`}
                    onClick={() =>
                      onChange({
                        ...doc,
                        demo: {
                          ...doc.demo!,
                          chapters: doc.demo!.chapters.filter((_, i) => i !== idx),
                        },
                      })
                    }
                  >
                    <TrashIcon size={14} />
                  </button>
                </div>
              </div>
            ))}
          </>
        ) : (
          <div className={styles.labelHint}>
            Enable to attach a short WebM/MP4 walkthrough loop with chapters.
          </div>
        )}
      </CollapsibleSection>

      {/* 4. Overview Fields */}
      <CollapsibleSection
        title="Overview Fields (At a Glance, Anatomy, Rules)"
        defaultOpen={fm.type === 'overview' || Boolean(doc.atAGlance) || Boolean(doc.anatomyShot)}
      >
        <div className={styles.fieldRow3}>
          <div className={styles.field}>
            <label htmlFor="overview-where" className={styles.label}>
              Where (nav path)
            </label>
            <input
              id="overview-where"
              type="text"
              value={doc.atAGlance?.where ?? ''}
              onChange={(e) => {
                const current = doc.atAGlance ?? { where: '', who: '', connectsTo: '' };
                onChange({ ...doc, atAGlance: { ...current, where: e.target.value } });
              }}
              className={`${styles.input} ${styles.inputCompact}`}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="overview-who" className={styles.label}>
              Who uses it
            </label>
            <input
              id="overview-who"
              type="text"
              value={doc.atAGlance?.who ?? ''}
              onChange={(e) => {
                const current = doc.atAGlance ?? { where: '', who: '', connectsTo: '' };
                onChange({ ...doc, atAGlance: { ...current, who: e.target.value } });
              }}
              className={`${styles.input} ${styles.inputCompact}`}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="overview-connects" className={styles.label}>
              Connects to
            </label>
            <input
              id="overview-connects"
              type="text"
              value={doc.atAGlance?.connectsTo ?? ''}
              onChange={(e) => {
                const current = doc.atAGlance ?? { where: '', who: '', connectsTo: '' };
                onChange({ ...doc, atAGlance: { ...current, connectsTo: e.target.value } });
              }}
              className={`${styles.input} ${styles.inputCompact}`}
            />
          </div>
        </div>

        <div className={styles.field}>
          <span className={styles.label}>Anatomy Screenshot</span>
          {renderShotEditor(
            doc.anatomyShot,
            (nextShot) => {
              const updated = { ...doc };
              if (nextShot) updated.anatomyShot = nextShot;
              else delete updated.anatomyShot;
              onChange(updated);
            },
            () => setAnnotTarget({ kind: 'anatomy' }),
            () => setMediaTarget({ kind: 'anatomy' }),
            'anatomy',
          )}
        </div>

        <div className={styles.field}>
          <label htmlFor="overview-maker-checker" className={styles.label}>
            Maker-Checker Note
          </label>
          <textarea
            id="overview-maker-checker"
            value={doc.makerCheckerNote ?? ''}
            onChange={(e) => {
              const updated = { ...doc };
              if (e.target.value) updated.makerCheckerNote = e.target.value;
              else delete updated.makerCheckerNote;
              onChange(updated);
            }}
            className={styles.textarea}
            style={{ minHeight: 58 }}
          />
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 13 }}>Key Rules ({doc.keyRules.length})</strong>
          <button
            type="button"
            className={`${styles.btnSecondary} ${styles.btnSmall}`}
            onClick={() =>
              onChange({
                ...doc,
                keyRules: [...doc.keyRules, { title: 'Rule title', body: 'Rule details' }],
              })
            }
          >
            + Add rule
          </button>
        </div>
        {doc.keyRules.map((rule, idx) => (
          <div key={idx} className={styles.itemCard} style={{ padding: 12 }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                aria-label={`Rule ${idx + 1} title`}
                placeholder="Rule title"
                value={rule.title}
                onChange={(e) => {
                  const keyRules = [...doc.keyRules];
                  keyRules[idx] = { ...rule, title: e.target.value };
                  onChange({ ...doc, keyRules });
                }}
                className={`${styles.input} ${styles.inputCompact}`}
              />
              <button
                type="button"
                className={`${styles.btnDanger} ${styles.btnSmall} ${styles.btnIcon}`}
                aria-label={`Remove rule ${idx + 1}`}
                onClick={() =>
                  onChange({ ...doc, keyRules: doc.keyRules.filter((_, i) => i !== idx) })
                }
              >
                <TrashIcon size={13} />
              </button>
            </div>
            <textarea
              aria-label={`Rule ${idx + 1} body`}
              placeholder="Rule body"
              value={rule.body}
              onChange={(e) => {
                const keyRules = [...doc.keyRules];
                keyRules[idx] = { ...rule, body: e.target.value };
                onChange({ ...doc, keyRules });
              }}
              className={styles.textarea}
              style={{ minHeight: 52 }}
            />
          </div>
        ))}
      </CollapsibleSection>

      {/* 5. StateFlow Builder */}
      <CollapsibleSection
        title="State Flow Builder"
        badge={`${doc.stateFlow.length}`}
        defaultOpen={doc.stateFlow.length > 0}
        headerExtra={
          <button
            type="button"
            className={`${styles.btnSecondary} ${styles.btnSmall}`}
            onClick={() =>
              onChange({
                ...doc,
                stateFlow: [...doc.stateFlow, { label: 'New', tone: 'info', branch: 'main' }],
              })
            }
          >
            <PlusIcon size={14} />
            <span>Add state</span>
          </button>
        }
      >
        {doc.stateFlow.length === 0 ? (
          <div className={styles.labelHint}>No workflow states defined.</div>
        ) : (
          doc.stateFlow.map((node, idx) => (
            <div key={idx} className={styles.itemCard} style={{ padding: 12 }}>
              <div className={styles.fieldRow3}>
                <input
                  type="text"
                  aria-label={`State ${idx + 1} label`}
                  value={node.label}
                  placeholder="State label"
                  onChange={(e) => {
                    const stateFlow = [...doc.stateFlow];
                    stateFlow[idx] = { ...node, label: e.target.value };
                    onChange({ ...doc, stateFlow });
                  }}
                  className={`${styles.input} ${styles.inputCompact}`}
                />
                <select
                  aria-label={`State ${idx + 1} tone`}
                  value={node.tone}
                  onChange={(e) => {
                    const stateFlow = [...doc.stateFlow];
                    stateFlow[idx] = {
                      ...node,
                      tone: e.target.value as 'neutral' | 'info' | 'success' | 'warning' | 'error',
                    };
                    onChange({ ...doc, stateFlow });
                  }}
                  className={`${styles.select} ${styles.selectCompact}`}
                >
                  <option value="neutral">Neutral</option>
                  <option value="info">Info</option>
                  <option value="success">Success</option>
                  <option value="warning">Warning</option>
                  <option value="error">Error</option>
                </select>
                <div style={{ display: 'flex', gap: 6 }}>
                  <select
                    aria-label={`State ${idx + 1} branch`}
                    value={node.branch}
                    onChange={(e) => {
                      const stateFlow = [...doc.stateFlow];
                      stateFlow[idx] = {
                        ...node,
                        branch: e.target.value as 'main' | 'exception',
                      };
                      onChange({ ...doc, stateFlow });
                    }}
                    className={`${styles.select} ${styles.selectCompact}`}
                  >
                    <option value="main">Main</option>
                    <option value="exception">Exception</option>
                  </select>
                  <button
                    type="button"
                    className={`${styles.btnGhost} ${styles.btnSmall} ${styles.btnIcon}`}
                    disabled={idx === 0}
                    aria-label={`Move state ${idx + 1} up`}
                    onClick={() =>
                      onChange({ ...doc, stateFlow: moveItem(doc.stateFlow, idx, idx - 1) })
                    }
                  >
                    <ArrowUpIcon size={13} />
                  </button>
                  <button
                    type="button"
                    className={`${styles.btnGhost} ${styles.btnSmall} ${styles.btnIcon}`}
                    disabled={idx === doc.stateFlow.length - 1}
                    aria-label={`Move state ${idx + 1} down`}
                    onClick={() =>
                      onChange({ ...doc, stateFlow: moveItem(doc.stateFlow, idx, idx + 1) })
                    }
                  >
                    <ArrowDownIcon size={13} />
                  </button>
                  <button
                    type="button"
                    className={`${styles.btnDanger} ${styles.btnSmall} ${styles.btnIcon}`}
                    aria-label={`Remove state ${idx + 1}`}
                    onClick={() =>
                      onChange({ ...doc, stateFlow: doc.stateFlow.filter((_, i) => i !== idx) })
                    }
                  >
                    <TrashIcon size={13} />
                  </button>
                </div>
              </div>
              <input
                type="text"
                aria-label={`State ${idx + 1} note`}
                value={node.note ?? ''}
                placeholder="Optional note"
                onChange={(e) => {
                  const stateFlow = [...doc.stateFlow];
                  const next = { ...node };
                  if (e.target.value) next.note = e.target.value;
                  else delete next.note;
                  stateFlow[idx] = next;
                  onChange({ ...doc, stateFlow });
                }}
                className={`${styles.input} ${styles.inputCompact}`}
              />
            </div>
          ))
        )}
      </CollapsibleSection>

      {/* 6. Role Matrix Builder */}
      <CollapsibleSection
        title="Role Matrix"
        badge={`${doc.roleMatrix.length}`}
        defaultOpen={doc.roleMatrix.length > 0}
        headerExtra={
          <button
            type="button"
            className={`${styles.btnSecondary} ${styles.btnSmall}`}
            onClick={() =>
              onChange({
                ...doc,
                roleMatrix: [
                  ...doc.roleMatrix,
                  { role: 'sales', view: true, create: false, approve: false },
                ],
              })
            }
          >
            <PlusIcon size={14} />
            <span>Add role row</span>
          </button>
        }
      >
        {doc.roleMatrix.length === 0 ? (
          <div className={styles.labelHint}>No role permission matrix rows yet.</div>
        ) : (
          doc.roleMatrix.map((row, idx) => (
            <div key={idx} className={styles.itemCard} style={{ padding: 12 }}>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <select
                  aria-label={`Role row ${idx + 1} role`}
                  value={row.role}
                  onChange={(e) => {
                    const roleMatrix = [...doc.roleMatrix];
                    roleMatrix[idx] = { ...row, role: e.target.value as DocRole };
                    onChange({ ...doc, roleMatrix });
                  }}
                  className={`${styles.select} ${styles.selectCompact}`}
                  style={{ width: 180 }}
                >
                  {DOC_ROLES.map((role) => (
                    <option key={role} value={role}>
                      {ROLE_LABELS[role]}
                    </option>
                  ))}
                </select>
                <label className={styles.checkboxLabel}>
                  <input
                    type="checkbox"
                    aria-label={`View permission for ${ROLE_LABELS[row.role]}`}
                    checked={row.view}
                    onChange={(e) => {
                      const roleMatrix = [...doc.roleMatrix];
                      roleMatrix[idx] = { ...row, view: e.target.checked };
                      onChange({ ...doc, roleMatrix });
                    }}
                  />
                  <span>View</span>
                </label>
                <label className={styles.checkboxLabel}>
                  <input
                    type="checkbox"
                    aria-label={`Create permission for ${ROLE_LABELS[row.role]}`}
                    checked={row.create}
                    onChange={(e) => {
                      const roleMatrix = [...doc.roleMatrix];
                      roleMatrix[idx] = { ...row, create: e.target.checked };
                      onChange({ ...doc, roleMatrix });
                    }}
                  />
                  <span>Create</span>
                </label>
                <label className={styles.checkboxLabel}>
                  <input
                    type="checkbox"
                    aria-label={`Approve permission for ${ROLE_LABELS[row.role]}`}
                    checked={row.approve}
                    onChange={(e) => {
                      const roleMatrix = [...doc.roleMatrix];
                      roleMatrix[idx] = { ...row, approve: e.target.checked };
                      onChange({ ...doc, roleMatrix });
                    }}
                  />
                  <span>Approve</span>
                </label>
                <input
                  type="text"
                  aria-label={`Role row ${idx + 1} note`}
                  placeholder="Optional note"
                  value={row.note ?? ''}
                  onChange={(e) => {
                    const roleMatrix = [...doc.roleMatrix];
                    const next = { ...row };
                    if (e.target.value) next.note = e.target.value;
                    else delete next.note;
                    roleMatrix[idx] = next;
                    onChange({ ...doc, roleMatrix });
                  }}
                  className={`${styles.input} ${styles.inputCompact}`}
                  style={{ flex: 1, minWidth: 140 }}
                />
                <button
                  type="button"
                  className={`${styles.btnDanger} ${styles.btnSmall} ${styles.btnIcon}`}
                  aria-label={`Remove role row ${idx + 1}`}
                  onClick={() =>
                    onChange({ ...doc, roleMatrix: doc.roleMatrix.filter((_, i) => i !== idx) })
                  }
                >
                  <TrashIcon size={13} />
                </button>
              </div>
            </div>
          ))
        )}
      </CollapsibleSection>

      {/* 7. Outcome & Blocked Issues */}
      <CollapsibleSection
        title="Outcome & Blocked Issues"
        badge={`${doc.blockedIssues.length} FAQ`}
        defaultOpen={Boolean(doc.outcome) || doc.blockedIssues.length > 0}
      >
        <div className={styles.fieldRow3}>
          <div className={styles.field}>
            <label htmlFor="outcome-state-change" className={styles.label}>
              State change
            </label>
            <input
              id="outcome-state-change"
              type="text"
              value={doc.outcome?.stateChange ?? ''}
              placeholder="e.g. Status moves to Pending Approval"
              onChange={(e) => {
                const cur = doc.outcome ?? { stateChange: '', downstreamEffects: [] };
                onChange({ ...doc, outcome: { ...cur, stateChange: e.target.value } });
              }}
              className={`${styles.input} ${styles.inputCompact}`}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="outcome-toast" className={styles.label}>
              Toast copy
            </label>
            <input
              id="outcome-toast"
              type="text"
              value={doc.outcome?.toastCopy ?? ''}
              onChange={(e) => {
                const cur = { ...(doc.outcome ?? { stateChange: '', downstreamEffects: [] }) };
                if (e.target.value) cur.toastCopy = e.target.value;
                else delete cur.toastCopy;
                onChange({ ...doc, outcome: cur });
              }}
              className={`${styles.input} ${styles.inputCompact}`}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="outcome-redirect" className={styles.label}>
              Redirect path
            </label>
            <input
              id="outcome-redirect"
              type="text"
              value={doc.outcome?.redirectPath ?? ''}
              onChange={(e) => {
                const cur = { ...(doc.outcome ?? { stateChange: '', downstreamEffects: [] }) };
                if (e.target.value) cur.redirectPath = e.target.value;
                else delete cur.redirectPath;
                onChange({ ...doc, outcome: cur });
              }}
              className={`${styles.input} ${styles.inputCompact} ${styles.monoInput}`}
            />
          </div>
        </div>
        <div className={styles.field}>
          <label htmlFor="outcome-downstream" className={styles.label}>
            Downstream effects (one per line)
          </label>
          <textarea
            id="outcome-downstream"
            value={(doc.outcome?.downstreamEffects ?? []).join('\n')}
            onChange={(e) => {
              const cur = doc.outcome ?? { stateChange: '', downstreamEffects: [] };
              onChange({
                ...doc,
                outcome: { ...cur, downstreamEffects: parseLinesOnly(e.target.value) },
              });
            }}
            className={styles.textarea}
            style={{ minHeight: 54 }}
          />
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 13 }}>
            Blocked Issues / Troubleshooting ({doc.blockedIssues.length})
          </strong>
          <button
            type="button"
            className={`${styles.btnSecondary} ${styles.btnSmall}`}
            onClick={() =>
              onChange({
                ...doc,
                blockedIssues: [
                  ...doc.blockedIssues,
                  {
                    question: 'Why is the button disabled?',
                    answer: 'Explain the exact prerequisite.',
                  },
                ],
              })
            }
          >
            + Add issue
          </button>
        </div>
        {doc.blockedIssues.map((issue, idx) => (
          <div key={idx} className={styles.itemCard} style={{ padding: 12 }}>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                type="text"
                aria-label={`Issue ${idx + 1} question`}
                placeholder="Question"
                value={issue.question}
                onChange={(e) => {
                  const blockedIssues = [...doc.blockedIssues];
                  blockedIssues[idx] = { ...issue, question: e.target.value };
                  onChange({ ...doc, blockedIssues });
                }}
                className={`${styles.input} ${styles.inputCompact}`}
              />
              <button
                type="button"
                className={`${styles.btnDanger} ${styles.btnSmall} ${styles.btnIcon}`}
                aria-label={`Remove blocked issue ${idx + 1}`}
                onClick={() =>
                  onChange({
                    ...doc,
                    blockedIssues: doc.blockedIssues.filter((_, i) => i !== idx),
                  })
                }
              >
                <TrashIcon size={13} />
              </button>
            </div>
            <textarea
              aria-label={`Issue ${idx + 1} answer`}
              placeholder="Answer"
              value={issue.answer}
              onChange={(e) => {
                const blockedIssues = [...doc.blockedIssues];
                blockedIssues[idx] = { ...issue, answer: e.target.value };
                onChange({ ...doc, blockedIssues });
              }}
              className={styles.textarea}
              style={{ minHeight: 52 }}
            />
          </div>
        ))}
      </CollapsibleSection>

      {/* 8. Quickstart Checklist & Handoffs */}
      <CollapsibleSection
        title="Quickstart Checklist & Handoffs"
        badge={`${doc.checklist.length}`}
        defaultOpen={fm.type === 'quickstart' || doc.checklist.length > 0}
        headerExtra={
          <button
            type="button"
            className={`${styles.btnSecondary} ${styles.btnSmall}`}
            onClick={() =>
              onChange({
                ...doc,
                checklist: [
                  ...doc.checklist,
                  {
                    id: `chk-${doc.checklist.length + 1}`,
                    title: 'Checklist item',
                    href: '/docs',
                    summary: 'What to complete first.',
                  },
                ],
              })
            }
          >
            <PlusIcon size={14} />
            <span>Add item</span>
          </button>
        }
      >
        {doc.checklist.map((item, idx) => (
          <div key={idx} className={styles.itemCard} style={{ padding: 12 }}>
            <div className={styles.fieldRow3}>
              <input
                type="text"
                aria-label={`Checklist item ${idx + 1} ID`}
                placeholder="ID"
                value={item.id}
                onChange={(e) => {
                  const checklist = [...doc.checklist];
                  checklist[idx] = { ...item, id: e.target.value };
                  onChange({ ...doc, checklist });
                }}
                className={`${styles.input} ${styles.inputCompact} ${styles.monoInput}`}
              />
              <input
                type="text"
                aria-label={`Checklist item ${idx + 1} title`}
                placeholder="Title"
                value={item.title}
                onChange={(e) => {
                  const checklist = [...doc.checklist];
                  checklist[idx] = { ...item, title: e.target.value };
                  onChange({ ...doc, checklist });
                }}
                className={`${styles.input} ${styles.inputCompact}`}
              />
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type="text"
                  aria-label={`Checklist item ${idx + 1} URL`}
                  placeholder="/docs/..."
                  value={item.href}
                  onChange={(e) => {
                    const checklist = [...doc.checklist];
                    checklist[idx] = { ...item, href: e.target.value };
                    onChange({ ...doc, checklist });
                  }}
                  className={`${styles.input} ${styles.inputCompact} ${styles.monoInput}`}
                />
                <button
                  type="button"
                  className={`${styles.btnDanger} ${styles.btnSmall} ${styles.btnIcon}`}
                  aria-label={`Remove checklist item ${idx + 1}`}
                  onClick={() =>
                    onChange({ ...doc, checklist: doc.checklist.filter((_, i) => i !== idx) })
                  }
                >
                  <TrashIcon size={13} />
                </button>
              </div>
            </div>
            <input
              type="text"
              aria-label={`Checklist item ${idx + 1} summary`}
              placeholder="Summary"
              value={item.summary}
              onChange={(e) => {
                const checklist = [...doc.checklist];
                checklist[idx] = { ...item, summary: e.target.value };
                onChange({ ...doc, checklist });
              }}
              className={`${styles.input} ${styles.inputCompact}`}
            />
          </div>
        ))}

        <div className={styles.fieldRow2}>
          <div className={styles.field}>
            <label htmlFor="handoffs-from" className={styles.label}>
              Handoffs From (one per line)
            </label>
            <textarea
              id="handoffs-from"
              value={(doc.handoffs?.from ?? []).join('\n')}
              onChange={(e) =>
                onChange({
                  ...doc,
                  handoffs: {
                    from: parseLinesOnly(e.target.value),
                    to: doc.handoffs?.to ?? [],
                  },
                })
              }
              className={styles.textarea}
              style={{ minHeight: 58 }}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="handoffs-to" className={styles.label}>
              Handoffs To (one per line)
            </label>
            <textarea
              id="handoffs-to"
              value={(doc.handoffs?.to ?? []).join('\n')}
              onChange={(e) =>
                onChange({
                  ...doc,
                  handoffs: {
                    from: doc.handoffs?.from ?? [],
                    to: parseLinesOnly(e.target.value),
                  },
                })
              }
              className={styles.textarea}
              style={{ minHeight: 58 }}
            />
          </div>
        </div>
      </CollapsibleSection>

      {/* 9. Portal Scope */}
      <CollapsibleSection
        title="Portal Scope (External vs Internal)"
        defaultOpen={fm.type === 'portal' || Boolean(doc.portalScope)}
      >
        <div className={styles.fieldRow2}>
          <div className={styles.field}>
            <label htmlFor="portal-can-do" className={styles.label}>
              Portal Users Can Do (one per line)
            </label>
            <textarea
              id="portal-can-do"
              value={(doc.portalScope?.canDo ?? []).join('\n')}
              onChange={(e) =>
                onChange({
                  ...doc,
                  portalScope: {
                    canDo: parseLinesOnly(e.target.value),
                    staysInternal: doc.portalScope?.staysInternal ?? [],
                  },
                })
              }
              className={styles.textarea}
              style={{ minHeight: 68 }}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="portal-stays-internal" className={styles.label}>
              Stays Internal Only (one per line)
            </label>
            <textarea
              id="portal-stays-internal"
              value={(doc.portalScope?.staysInternal ?? []).join('\n')}
              onChange={(e) =>
                onChange({
                  ...doc,
                  portalScope: {
                    canDo: doc.portalScope?.canDo ?? [],
                    staysInternal: parseLinesOnly(e.target.value),
                  },
                })
              }
              className={styles.textarea}
              style={{ minHeight: 68 }}
            />
          </div>
        </div>
      </CollapsibleSection>

      {/* 10. Related Links */}
      <CollapsibleSection
        title="Related Links"
        badge={`${doc.related.length}`}
        defaultOpen={doc.related.length > 0}
        headerExtra={
          <button
            type="button"
            className={`${styles.btnSecondary} ${styles.btnSmall}`}
            onClick={() =>
              onChange({
                ...doc,
                related: [
                  ...doc.related,
                  { slug: 'getting-started', title: 'Related Guide', type: 'how-to' },
                ],
              })
            }
          >
            <PlusIcon size={14} />
            <span>Add link</span>
          </button>
        }
      >
        {doc.related.map((link, idx) => (
          <div key={idx} className={styles.itemCard} style={{ padding: 12 }}>
            <div className={styles.fieldRow3}>
              <input
                type="text"
                aria-label={`Related link ${idx + 1} slug`}
                placeholder="slug"
                value={link.slug}
                onChange={(e) => {
                  const related = [...doc.related];
                  related[idx] = { ...link, slug: e.target.value };
                  onChange({ ...doc, related });
                }}
                className={`${styles.input} ${styles.inputCompact} ${styles.monoInput}`}
              />
              <input
                type="text"
                aria-label={`Related link ${idx + 1} title`}
                placeholder="Link title"
                value={link.title}
                onChange={(e) => {
                  const related = [...doc.related];
                  related[idx] = { ...link, title: e.target.value };
                  onChange({ ...doc, related });
                }}
                className={`${styles.input} ${styles.inputCompact}`}
              />
              <div style={{ display: 'flex', gap: 6 }}>
                <select
                  aria-label={`Related link ${idx + 1} type`}
                  value={link.type}
                  onChange={(e) => {
                    const related = [...doc.related];
                    related[idx] = { ...link, type: e.target.value as DocType };
                    onChange({ ...doc, related });
                  }}
                  className={`${styles.select} ${styles.selectCompact}`}
                >
                  {DOC_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  aria-label={`Related link ${idx + 1} estimated minutes`}
                  min={1}
                  max={60}
                  placeholder="min"
                  value={link.estimatedMinutes ?? ''}
                  onChange={(e) => {
                    const related = [...doc.related];
                    const next = { ...link };
                    if (e.target.value) next.estimatedMinutes = Math.round(Number(e.target.value));
                    else delete next.estimatedMinutes;
                    related[idx] = next;
                    onChange({ ...doc, related });
                  }}
                  className={`${styles.input} ${styles.inputCompact}`}
                  style={{ width: 68 }}
                />
                <button
                  type="button"
                  className={`${styles.btnDanger} ${styles.btnSmall} ${styles.btnIcon}`}
                  aria-label={`Remove related link ${idx + 1}`}
                  onClick={() =>
                    onChange({ ...doc, related: doc.related.filter((_, i) => i !== idx) })
                  }
                >
                  <TrashIcon size={13} />
                </button>
              </div>
            </div>
            <input
              type="text"
              aria-label={`Related link ${idx + 1} description`}
              placeholder="Optional short description"
              value={link.description ?? ''}
              onChange={(e) => {
                const related = [...doc.related];
                const next = { ...link };
                if (e.target.value) next.description = e.target.value;
                else delete next.description;
                related[idx] = next;
                onChange({ ...doc, related });
              }}
              className={`${styles.input} ${styles.inputCompact}`}
            />
          </div>
        ))}
      </CollapsibleSection>

      {/* 11. Markdown Prose Body */}
      <CollapsibleSection
        title="Markdown Prose Body"
        defaultOpen={doc.bodyMarkdown.trim().length > 0}
        headerExtra={
          <button
            type="button"
            className={`${styles.btnSecondary} ${styles.btnSmall}`}
            onClick={() => setPreviewMarkdown((prev) => !prev)}
          >
            {previewMarkdown ? 'Edit Markdown' : 'Preview Text'}
          </button>
        }
      >
        {previewMarkdown ? (
          <div className={styles.mdPreview}>
            {doc.bodyMarkdown.trim() || 'No markdown body written yet.'}
          </div>
        ) : (
          <textarea
            aria-label="Markdown prose body"
            value={doc.bodyMarkdown}
            onChange={(e) => onChange({ ...doc, bodyMarkdown: e.target.value })}
            placeholder="## Overview&#10;Write supplementary prose, policy notes, or reference tables in Markdown..."
            className={`${styles.textarea} ${styles.monoInput}`}
            style={{ minHeight: 200 }}
          />
        )}
      </CollapsibleSection>

      {/* Sticky Save Bar */}
      <div className={styles.saveBarSticky}>
        <div
          role="status"
          aria-live="polite"
          style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13 }}
        >
          <span
            className={`${styles.statusDot} ${
              dirty ? styles.statusDotDraft : styles.statusDotPublished
            }`}
            aria-hidden="true"
          />
          <span>{dirty ? 'You have unsaved changes.' : 'All changes saved.'}</span>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            className={styles.btnPrimary}
            onClick={() => void handleSave()}
            disabled={saving}
          >
            <SaveIcon size={15} />
            <span>{saving ? 'Saving…' : isNew ? 'Create doc' : 'Save changes'}</span>
          </button>
        </div>
      </div>

      {/* Annotation Editor Modal */}
      {activeAnnotShot && (
        <AnnotationEditor
          open={annotTarget !== null}
          onOpenChange={(open) => {
            if (!open) setAnnotTarget(null);
          }}
          shot={activeAnnotShot}
          onSave={(updatedShot) => {
            if (annotTarget?.kind === 'anatomy') {
              onChange({ ...doc, anatomyShot: updatedShot });
            } else if (annotTarget?.kind === 'step') {
              const steps = [...doc.steps];
              const step = steps[annotTarget.index];
              if (step) {
                steps[annotTarget.index] = { ...step, shot: updatedShot };
                onChange({ ...doc, steps });
              }
            }
            toast.success(`Updated ${updatedShot.annotations.length} annotations.`);
          }}
        />
      )}

      {/* Media Picker Dialog */}
      <Dialog.Root
        open={mediaTarget !== null}
        onOpenChange={(open) => {
          if (!open) setMediaTarget(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className={styles.dialogOverlay} />
          <Dialog.Content className={`${styles.dialogContent} ${styles.dialogContentWide}`}>
            <div className={styles.dialogHeader}>
              <div>
                <Dialog.Title className={styles.dialogTitle}>Select Media Asset</Dialog.Title>
                <Dialog.Description className={styles.dialogDescription}>
                  Choose an existing uploaded asset or drag-and-drop a new screenshot or video.
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <button
                  type="button"
                  className={`${styles.btnGhost} ${styles.btnIcon}`}
                  aria-label="Close media picker"
                >
                  <CloseIcon size={18} />
                </button>
              </Dialog.Close>
            </div>
            <MediaLibrary onSelect={applyMediaSelection} defaultFolder={fm.module} />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Delete Confirmation Dialog */}
      <Dialog.Root open={confirmDeleteOpen} onOpenChange={setConfirmDeleteOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className={styles.dialogOverlay} />
          <Dialog.Content className={styles.dialogContent}>
            <div className={styles.dialogHeader}>
              <div>
                <Dialog.Title className={styles.dialogTitle}>
                  {isNew ? 'Discard new draft?' : 'Delete documentation page?'}
                </Dialog.Title>
                <Dialog.Description className={styles.dialogDescription}>
                  {isNew
                    ? 'Unsaved draft changes for this new page will be discarded.'
                    : `This permanently deletes "/docs/${fm.slug}" from the docs store.`}
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <button
                  type="button"
                  className={`${styles.btnGhost} ${styles.btnIcon}`}
                  aria-label="Close"
                >
                  <CloseIcon size={16} />
                </button>
              </Dialog.Close>
            </div>
            <div className={styles.dialogFooter}>
              <Dialog.Close asChild>
                <button type="button" className={styles.btnSecondary} disabled={deleting}>
                  Cancel
                </button>
              </Dialog.Close>
              <button
                type="button"
                className={`${styles.btnPrimary} ${styles.btnDangerSolid}`}
                onClick={() => void handleDelete()}
                disabled={deleting}
              >
                {deleting ? 'Deleting…' : isNew ? 'Discard draft' : 'Delete doc'}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
