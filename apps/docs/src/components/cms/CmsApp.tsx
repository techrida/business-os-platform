'use client';

import * as Dialog from '@radix-ui/react-dialog';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { toast } from 'sonner';

import {
  DOC_APPS,
  DOC_MODULES,
  DOC_TYPES,
  DocRecordSchema,
  MODULE_LABELS,
  type DocApp,
  type DocModule,
  type DocRecord,
  type DocType,
} from '@/lib/docs-schema';

import styles from './cms.module.css';
import { DocEditorForm } from './DocEditorForm';
import {
  AlertIcon,
  CloseIcon,
  CodeIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileTextIcon,
  ImageIcon,
  LogOutIcon,
  PlusIcon,
} from './icons';
import { MediaLibrary } from './MediaLibrary';

type ActiveTab = 'editor' | 'media' | 'json';

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function buildNewDocTemplate(slug: string, type: DocType, app: DocApp, mod: DocModule): DocRecord {
  const titleBase =
    slug
      .split('/')
      .pop()
      ?.replace(/[-_]+/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase()) ?? 'New Guide';

  return {
    frontmatter: {
      slug,
      title: titleBase.length >= 4 ? titleBase : `Guide: ${titleBase}`,
      description: 'Concise summary explaining what this Business OS guide covers.',
      type,
      app,
      module: mod,
      roles: ['all-staff'],
      estimatedMinutes: 3,
      permissions: [],
      prerequisites: [],
      keywords: [],
      lastVerified: todayIsoDate(),
      order: 100,
      status: 'draft',
      mediaStatus: 'text-only',
    },
    bodyMarkdown: '',
    stateFlow: [],
    roleMatrix: [],
    keyRules: [],
    steps:
      type === 'how-to'
        ? [
            {
              id: 'step-1',
              title: 'Open the module screen',
              summary: 'Navigate to the relevant page from the Business OS sidebar.',
              uiTargets: [],
            },
          ]
        : [],
    blockedIssues: [],
    checklist: [],
    related: [],
  };
}

interface CmsAppProps {
  initialDocs: DocRecord[];
}

export function CmsApp({ initialDocs }: CmsAppProps) {
  const router = useRouter();
  const [docs, setDocs] = useState<DocRecord[]>(() =>
    [...initialDocs].sort((a, b) => a.frontmatter.slug.localeCompare(b.frontmatter.slug)),
  );
  const [selectedSlug, setSelectedSlug] = useState<string | null>(
    initialDocs[0]?.frontmatter.slug ?? null,
  );
  const [draftDoc, setDraftDoc] = useState<DocRecord | null>(initialDocs[0] ?? null);
  const [isNewDraft, setIsNewDraft] = useState(false);
  const [dirty, setDirty] = useState(false);

  const [activeTab, setActiveTab] = useState<ActiveTab>('editor');
  const [rawJson, setRawJson] = useState<string>(() =>
    initialDocs[0] ? JSON.stringify(initialDocs[0], null, 2) : '',
  );
  const [jsonError, setJsonError] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState('');
  const [filterApp, setFilterApp] = useState<'all' | DocApp>('all');
  const [filterType, setFilterType] = useState<'all' | DocType>('all');
  const [filterModule, setFilterModule] = useState<'all' | DocModule>('all');
  const [filterStatus, setFilterStatus] = useState<'all' | 'published' | 'draft'>('all');

  // New doc dialog
  const [newDialogOpen, setNewDialogOpen] = useState(false);
  const [newSlug, setNewSlug] = useState('');
  const [newType, setNewType] = useState<DocType>('how-to');
  const [newApp, setNewApp] = useState<DocApp>('workspace');
  const [newModule, setNewModule] = useState<DocModule>('crm');
  const [newError, setNewError] = useState<string | null>(null);

  const [signingOut, setSigningOut] = useState(false);
  const tabRefs = useRef<Record<ActiveTab, HTMLButtonElement | null>>({
    editor: null,
    media: null,
    json: null,
  });

  function handleTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const order: ActiveTab[] = ['editor', 'media', 'json'];
    const currentIndex = order.indexOf(activeTab);
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % order.length;
    else if (event.key === 'ArrowLeft')
      nextIndex = (currentIndex - 1 + order.length) % order.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = order.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const nextTab = order[nextIndex];
    if (nextTab) {
      setActiveTab(nextTab);
      tabRefs.current[nextTab]?.focus();
    }
  }

  const filteredDocs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return docs.filter((doc) => {
      const fm = doc.frontmatter;
      if (filterApp !== 'all' && fm.app !== filterApp) return false;
      if (filterType !== 'all' && fm.type !== filterType) return false;
      if (filterModule !== 'all' && fm.module !== filterModule) return false;
      if (filterStatus !== 'all' && fm.status !== filterStatus) return false;
      if (q) {
        return (
          fm.title.toLowerCase().includes(q) ||
          fm.slug.toLowerCase().includes(q) ||
          fm.description.toLowerCase().includes(q) ||
          fm.keywords.some((kw) => kw.toLowerCase().includes(q))
        );
      }
      return true;
    });
  }, [docs, search, filterApp, filterType, filterModule, filterStatus]);

  function selectDoc(doc: DocRecord) {
    if (dirty && !window.confirm('Discard unsaved changes to the current document?')) {
      return;
    }
    setSelectedSlug(doc.frontmatter.slug);
    setDraftDoc(structuredClone(doc));
    setIsNewDraft(false);
    setDirty(false);
    setRawJson(JSON.stringify(doc, null, 2));
    setJsonError(null);
    if (activeTab === 'media') {
      setActiveTab('editor');
    }
  }

  function handleDocChange(next: DocRecord) {
    setDraftDoc(next);
    setDirty(true);
    setRawJson(JSON.stringify(next, null, 2));
    setJsonError(null);
  }

  function handleDocSaved(saved: DocRecord) {
    setDocs((prev) => {
      const exists = prev.some((d) => d.frontmatter.slug === saved.frontmatter.slug);
      const next = exists
        ? prev.map((d) => (d.frontmatter.slug === saved.frontmatter.slug ? saved : d))
        : [...prev, saved];
      return next.sort((a, b) => a.frontmatter.slug.localeCompare(b.frontmatter.slug));
    });
    setSelectedSlug(saved.frontmatter.slug);
    setDraftDoc(structuredClone(saved));
    setIsNewDraft(false);
    setDirty(false);
    setRawJson(JSON.stringify(saved, null, 2));
    setJsonError(null);
  }

  function handleDocDeleted(slug: string) {
    const remaining = docs.filter((d) => d.frontmatter.slug !== slug);
    setDocs(remaining);
    const next = remaining[0] ?? null;
    setSelectedSlug(next?.frontmatter.slug ?? null);
    setDraftDoc(next ? structuredClone(next) : null);
    setIsNewDraft(false);
    setDirty(false);
    setRawJson(next ? JSON.stringify(next, null, 2) : '');
    setJsonError(null);
  }

  function handleCreateDraft(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    const trimmed = newSlug
      .trim()
      .toLowerCase()
      .replace(/^\/+|\/+$/g, '');
    if (!trimmed || !/^[a-z0-9][a-z0-9/_-]*$/.test(trimmed) || trimmed.includes('..')) {
      setNewError('Use lowercase letters, numbers, hyphens, underscores, and / separators.');
      return;
    }
    if (docs.some((d) => d.frontmatter.slug === trimmed)) {
      setNewError(`A document with slug "${trimmed}" already exists.`);
      return;
    }
    if (dirty && !window.confirm('Discard unsaved changes to the current document?')) {
      return;
    }

    const template = buildNewDocTemplate(trimmed, newType, newApp, newModule);
    setSelectedSlug(trimmed);
    setDraftDoc(template);
    setIsNewDraft(true);
    setDirty(true);
    setRawJson(JSON.stringify(template, null, 2));
    setJsonError(null);
    setActiveTab('editor');
    setNewDialogOpen(false);
    setNewSlug('');
    setNewError(null);
  }

  function handleApplyRawJson() {
    setJsonError(null);
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawJson);
    } catch (err) {
      setJsonError(`Invalid JSON syntax: ${err instanceof Error ? err.message : 'parse error'}`);
      return;
    }

    const validated = DocRecordSchema.safeParse(parsedJson);
    if (!validated.success) {
      const summary = validated.error.issues
        .slice(0, 5)
        .map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`)
        .join(' | ');
      setJsonError(`Schema validation failed — ${summary}`);
      return;
    }

    setDraftDoc(validated.data);
    setSelectedSlug(validated.data.frontmatter.slug);
    setDirty(true);
    setRawJson(JSON.stringify(validated.data, null, 2));
    const exists = docs.some((d) => d.frontmatter.slug === validated.data.frontmatter.slug);
    setIsNewDraft(!exists);
    toast.success('JSON validated and applied to editor. Click Save changes to persist.');
  }

  async function handleCopyJson() {
    try {
      await navigator.clipboard.writeText(rawJson);
      toast.success('Copied raw JSON to clipboard.');
    } catch {
      toast.error('Clipboard copy failed.');
    }
  }

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await fetch('/api/docs-cms/auth', { method: 'DELETE' });
      router.refresh();
    } catch {
      toast.error('Could not sign out. Try refreshing the page.');
      setSigningOut(false);
    }
  }

  const liveHref = draftDoc ? `/docs/${draftDoc.frontmatter.slug}` : '/docs';

  return (
    <div className={styles.cmsRoot}>
      <a href="#cms-main-content" className={styles.skipLink}>
        Skip to editor content
      </a>
      <div className={styles.shell}>
        {/* Left Sidebar */}
        <aside className={styles.sidebar} aria-label="Documentation pages">
          <div className={styles.sidebarHeader}>
            <div className={styles.brandRow}>
              <div className={styles.brandTitleWrap}>
                <span className={styles.brandIcon} aria-hidden="true">
                  <FileTextIcon size={15} />
                </span>
                <h1 className={styles.brandTitle}>Docs CMS</h1>
              </div>
              <button
                type="button"
                className={`${styles.btnPrimary} ${styles.btnSmall}`}
                onClick={() => {
                  setNewError(null);
                  setNewDialogOpen(true);
                }}
              >
                <PlusIcon size={14} />
                <span>New Doc</span>
              </button>
            </div>
          </div>

          <div className={styles.sidebarFilters}>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search title, slug, keyword…"
              aria-label="Search docs"
              className={`${styles.input} ${styles.inputCompact}`}
            />
            <div className={styles.filterGrid}>
              <select
                value={filterApp}
                onChange={(e) => setFilterApp(e.target.value as 'all' | DocApp)}
                aria-label="Filter by app"
                className={`${styles.select} ${styles.selectCompact}`}
              >
                <option value="all">All apps</option>
                {DOC_APPS.map((app) => (
                  <option key={app} value={app}>
                    {app}
                  </option>
                ))}
              </select>

              <select
                value={filterType}
                onChange={(e) => setFilterType(e.target.value as 'all' | DocType)}
                aria-label="Filter by type"
                className={`${styles.select} ${styles.selectCompact}`}
              >
                <option value="all">All types</option>
                {DOC_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {type}
                  </option>
                ))}
              </select>

              <select
                value={filterModule}
                onChange={(e) => setFilterModule(e.target.value as 'all' | DocModule)}
                aria-label="Filter by module"
                className={`${styles.select} ${styles.selectCompact}`}
              >
                <option value="all">All modules</option>
                {DOC_MODULES.map((mod) => (
                  <option key={mod} value={mod}>
                    {MODULE_LABELS[mod]}
                  </option>
                ))}
              </select>

              <select
                value={filterStatus}
                onChange={(e) => setFilterStatus(e.target.value as 'all' | 'published' | 'draft')}
                aria-label="Filter by status"
                className={`${styles.select} ${styles.selectCompact}`}
              >
                <option value="all">All statuses</option>
                <option value="published">Published</option>
                <option value="draft">Draft</option>
              </select>
            </div>
            <div className={styles.docCountRow}>
              <span role="status" aria-live="polite">
                {filteredDocs.length} of {docs.length} docs
              </span>
              {(search ||
                filterApp !== 'all' ||
                filterType !== 'all' ||
                filterModule !== 'all' ||
                filterStatus !== 'all') && (
                <button
                  type="button"
                  className={styles.clearFiltersBtn}
                  onClick={() => {
                    setSearch('');
                    setFilterApp('all');
                    setFilterType('all');
                    setFilterModule('all');
                    setFilterStatus('all');
                  }}
                >
                  Clear filters
                </button>
              )}
            </div>
          </div>

          <ul className={styles.docList} aria-label="Documents">
            {isNewDraft && draftDoc && (
              <li>
                <button
                  type="button"
                  className={`${styles.docItem} ${styles.docItemActive}`}
                  aria-current="true"
                  onClick={() => setActiveTab('editor')}
                >
                  <div className={styles.docItemTitleRow}>
                    <span className={styles.docItemTitle}>{draftDoc.frontmatter.title}</span>
                    <span
                      className={`${styles.statusDot} ${styles.statusDotDraft}`}
                      aria-hidden="true"
                    />
                    <span className={styles.srOnly}>Draft (unsaved)</span>
                  </div>
                  <span className={styles.docItemSlug}>{draftDoc.frontmatter.slug}</span>
                  <div className={styles.docItemMeta}>
                    <span className={`${styles.badge} ${styles.badgeWarning}`}>new</span>
                    <span className={`${styles.badge} ${styles.badgeInfo}`}>
                      {draftDoc.frontmatter.type}
                    </span>
                  </div>
                </button>
              </li>
            )}

            {filteredDocs.length === 0 ? (
              <li
                style={{
                  padding: 16,
                  fontSize: 13,
                  color: 'var(--cms-text-secondary)',
                  textAlign: 'center',
                }}
              >
                No documents match the current filters.
              </li>
            ) : (
              filteredDocs.map((doc) => {
                const fm = doc.frontmatter;
                const active = !isNewDraft && selectedSlug === fm.slug;
                return (
                  <li key={fm.slug}>
                    <button
                      type="button"
                      className={`${styles.docItem} ${active ? styles.docItemActive : ''}`}
                      aria-current={active ? 'true' : undefined}
                      onClick={() => selectDoc(doc)}
                    >
                      <div className={styles.docItemTitleRow}>
                        <span className={styles.docItemTitle}>{fm.title}</span>
                        <span
                          className={`${styles.statusDot} ${
                            fm.status === 'published'
                              ? styles.statusDotPublished
                              : styles.statusDotDraft
                          }`}
                          title={fm.status}
                          aria-hidden="true"
                        />
                        <span className={styles.srOnly}>{fm.status}</span>
                      </div>
                      <span className={styles.docItemSlug}>{fm.slug}</span>
                      <div className={styles.docItemMeta}>
                        <span className={`${styles.badge} ${styles.badgeInfo}`}>{fm.type}</span>
                        <span className={`${styles.badge} ${styles.badgeNeutral}`}>
                          {fm.module}
                        </span>
                      </div>
                    </button>
                  </li>
                );
              })
            )}
          </ul>

          <div className={styles.sidebarFooter}>
            <Link href="/docs" className={styles.linkBack} style={{ fontSize: 13 }}>
              ← Public /docs
            </Link>
            <button
              type="button"
              className={`${styles.btnSecondary} ${styles.btnSmall}`}
              onClick={() => void handleSignOut()}
              disabled={signingOut}
            >
              <LogOutIcon size={14} />
              <span>{signingOut ? 'Signing out…' : 'Sign out'}</span>
            </button>
          </div>
        </aside>

        {/* Main Area */}
        <div className={styles.main}>
          <header className={styles.topbar}>
            <div className={styles.topbarLeft}>
              <div
                className={styles.tabBar}
                role="tablist"
                aria-label="CMS views"
                onKeyDown={handleTabKeyDown}
              >
                <button
                  ref={(el) => {
                    tabRefs.current.editor = el;
                  }}
                  type="button"
                  role="tab"
                  id="cms-tab-editor"
                  aria-selected={activeTab === 'editor'}
                  aria-controls="cms-panel-editor"
                  tabIndex={activeTab === 'editor' ? 0 : -1}
                  className={`${styles.tabBtn} ${activeTab === 'editor' ? styles.tabBtnActive : ''}`}
                  onClick={() => setActiveTab('editor')}
                >
                  <FileTextIcon size={15} />
                  <span>Editor</span>
                </button>
                <button
                  ref={(el) => {
                    tabRefs.current.media = el;
                  }}
                  type="button"
                  role="tab"
                  id="cms-tab-media"
                  aria-selected={activeTab === 'media'}
                  aria-controls="cms-panel-media"
                  tabIndex={activeTab === 'media' ? 0 : -1}
                  className={`${styles.tabBtn} ${activeTab === 'media' ? styles.tabBtnActive : ''}`}
                  onClick={() => setActiveTab('media')}
                >
                  <ImageIcon size={15} />
                  <span>Media Library</span>
                </button>
                <button
                  ref={(el) => {
                    tabRefs.current.json = el;
                  }}
                  type="button"
                  role="tab"
                  id="cms-tab-json"
                  aria-selected={activeTab === 'json'}
                  aria-controls="cms-panel-json"
                  tabIndex={activeTab === 'json' ? 0 : -1}
                  className={`${styles.tabBtn} ${activeTab === 'json' ? styles.tabBtnActive : ''}`}
                  onClick={() => setActiveTab('json')}
                >
                  <CodeIcon size={15} />
                  <span>Raw JSON</span>
                </button>
              </div>
            </div>

            <div className={styles.topbarRight}>
              <a
                href={liveHref}
                target="_blank"
                rel="noreferrer"
                className={`${styles.btnSecondary} ${styles.btnSmall}`}
              >
                <span>
                  Open live page
                  <span className={styles.srOnly}> (opens in a new tab)</span>
                </span>
                <ExternalLinkIcon size={13} />
              </a>
            </div>
          </header>

          <main id="cms-main-content" tabIndex={-1} className={styles.mainContent}>
            {activeTab === 'media' ? (
              <div role="tabpanel" id="cms-panel-media" aria-labelledby="cms-tab-media">
                <h2 className={styles.srOnly}>Media Library</h2>
                <MediaLibrary defaultFolder={draftDoc?.frontmatter.module ?? ''} />
              </div>
            ) : activeTab === 'json' ? (
              <section
                role="tabpanel"
                id="cms-panel-json"
                aria-labelledby="cms-tab-json"
                className={styles.jsonCard}
              >
                <div className={styles.jsonToolbar}>
                  <div>
                    <h2 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>Raw DocRecord JSON</h2>
                    <span className={styles.labelHint}>
                      Paste structured JSON directly (e.g. from DeepSeek), validate against
                      DocRecordSchema, then apply &amp; save.
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className={`${styles.btnSecondary} ${styles.btnSmall}`}
                      onClick={() => void handleCopyJson()}
                    >
                      <CopyIcon size={13} />
                      <span>Copy JSON</span>
                    </button>
                    <button
                      type="button"
                      className={`${styles.btnSecondary} ${styles.btnSmall}`}
                      onClick={() => {
                        try {
                          setRawJson(JSON.stringify(JSON.parse(rawJson), null, 2));
                          setJsonError(null);
                        } catch (err) {
                          setJsonError(
                            `Cannot format invalid JSON: ${err instanceof Error ? err.message : 'parse error'}`,
                          );
                        }
                      }}
                    >
                      Format
                    </button>
                    <button
                      type="button"
                      className={`${styles.btnPrimary} ${styles.btnSmall}`}
                      onClick={handleApplyRawJson}
                    >
                      Validate &amp; Apply
                    </button>
                  </div>
                </div>

                {jsonError && (
                  <div
                    id="raw-json-error"
                    className={styles.alertError}
                    role="alert"
                    aria-live="assertive"
                  >
                    <AlertIcon size={16} style={{ flexShrink: 0 }} />
                    <span>{jsonError}</span>
                  </div>
                )}

                <textarea
                  value={rawJson}
                  onChange={(e) => setRawJson(e.target.value)}
                  spellCheck={false}
                  aria-label="Raw document JSON"
                  aria-invalid={jsonError ? 'true' : undefined}
                  aria-describedby={jsonError ? 'raw-json-error' : undefined}
                  className={`${styles.textarea} ${styles.jsonTextarea}`}
                />
              </section>
            ) : draftDoc ? (
              <div role="tabpanel" id="cms-panel-editor" aria-labelledby="cms-tab-editor">
                <DocEditorForm
                  doc={draftDoc}
                  isNew={isNewDraft}
                  dirty={dirty}
                  onChange={handleDocChange}
                  onSaved={handleDocSaved}
                  onDeleted={handleDocDeleted}
                />
              </div>
            ) : (
              <div
                role="tabpanel"
                id="cms-panel-editor"
                aria-labelledby="cms-tab-editor"
                className={styles.emptyPane}
              >
                <h2 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>
                  Select a document or create a new one
                </h2>
                <span className={styles.labelHint}>
                  Use the sidebar to pick an existing guide, or paste JSON in the Raw JSON tab.
                </span>
                <button
                  type="button"
                  className={styles.btnPrimary}
                  onClick={() => {
                    setNewError(null);
                    setNewDialogOpen(true);
                  }}
                >
                  <PlusIcon size={15} />
                  <span>Create first doc</span>
                </button>
              </div>
            )}
          </main>
        </div>
      </div>

      {/* New Doc Dialog */}
      <Dialog.Root open={newDialogOpen} onOpenChange={setNewDialogOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className={styles.dialogOverlay} />
          <Dialog.Content className={styles.dialogContent}>
            <div className={styles.dialogHeader}>
              <div>
                <Dialog.Title className={styles.dialogTitle}>
                  Create new documentation page
                </Dialog.Title>
                <Dialog.Description className={styles.dialogDescription}>
                  Choose a unique slug and starting archetype. You can change the archetype and add
                  screenshots afterward.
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

            <form onSubmit={handleCreateDraft} noValidate>
              <div style={{ display: 'grid', gap: 14, marginTop: 16 }}>
                {newError && (
                  <div
                    id="new-doc-slug-error"
                    className={styles.alertError}
                    role="alert"
                    aria-live="assertive"
                  >
                    <span>{newError}</span>
                  </div>
                )}

                <div className={styles.field}>
                  <label htmlFor="new-doc-slug" className={styles.label}>
                    Slug{' '}
                    <span className={styles.requiredMark} aria-hidden="true">
                      *
                    </span>
                  </label>
                  <input
                    id="new-doc-slug"
                    type="text"
                    autoFocus
                    required
                    aria-required="true"
                    aria-invalid={newError ? 'true' : undefined}
                    aria-describedby={newError ? 'new-doc-slug-error' : undefined}
                    placeholder="crm/leads/qualify-lead"
                    value={newSlug}
                    onChange={(e) => {
                      setNewSlug(e.target.value);
                      setNewError(null);
                    }}
                    className={`${styles.input} ${styles.monoInput}`}
                  />
                </div>

                <div className={styles.fieldRow3}>
                  <div className={styles.field}>
                    <label htmlFor="new-doc-type" className={styles.label}>
                      Archetype
                    </label>
                    <select
                      id="new-doc-type"
                      value={newType}
                      onChange={(e) => setNewType(e.target.value as DocType)}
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
                    <label htmlFor="new-doc-app" className={styles.label}>
                      App
                    </label>
                    <select
                      id="new-doc-app"
                      value={newApp}
                      onChange={(e) => setNewApp(e.target.value as DocApp)}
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
                    <label htmlFor="new-doc-mod" className={styles.label}>
                      Module
                    </label>
                    <select
                      id="new-doc-mod"
                      value={newModule}
                      onChange={(e) => setNewModule(e.target.value as DocModule)}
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
              </div>

              <div className={styles.dialogFooter}>
                <Dialog.Close asChild>
                  <button type="button" className={styles.btnSecondary}>
                    Cancel
                  </button>
                </Dialog.Close>
                <button type="submit" className={styles.btnPrimary}>
                  Create draft
                </button>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
