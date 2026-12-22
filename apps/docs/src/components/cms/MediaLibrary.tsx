'use client';

import * as Dialog from '@radix-ui/react-dialog';
import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { toast } from 'sonner';

import styles from './cms.module.css';
import { CloseIcon, CopyIcon, TrashIcon, UploadIcon } from './icons';

export interface MediaAssetItem {
  key: string;
  url: string;
  contentType: string;
  size: number;
  lastModified?: string;
}

const ACCEPTED_TYPES = [
  'image/webp',
  'image/png',
  'image/jpeg',
  'image/svg+xml',
  'video/webm',
  'video/mp4',
];
const MAX_BYTES = 15 * 1024 * 1024;

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function isVideo(item: MediaAssetItem): boolean {
  return (
    item.contentType.startsWith('video/') ||
    item.key.toLowerCase().endsWith('.webm') ||
    item.key.toLowerCase().endsWith('.mp4')
  );
}

interface MediaLibraryProps {
  /** Optional callback to select an asset directly when opened as a picker */
  onSelect?: (item: MediaAssetItem) => void;
  /** Optional default folder prefix for uploads */
  defaultFolder?: string;
}

export function MediaLibrary({ onSelect, defaultFolder = '' }: MediaLibraryProps) {
  const [items, setItems] = useState<MediaAssetItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [search, setSearch] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | 'image' | 'video'>('all');
  const [folder, setFolder] = useState(defaultFolder);
  const [error, setError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MediaAssetItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const fetchMedia = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch('/api/docs-cms/media', { cache: 'no-store' });
      const data = (await response.json().catch(() => null)) as {
        items?: MediaAssetItem[];
        error?: string;
      } | null;
      if (!response.ok) {
        setError(data?.error ?? 'Failed to load media library.');
        setItems([]);
        return;
      }
      setItems(Array.isArray(data?.items) ? data.items : []);
    } catch {
      setError('Could not connect to /api/docs-cms/media.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchMedia();
  }, [fetchMedia]);

  const uploadFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;

      setUploading(true);
      setError(null);
      let uploadedCount = 0;

      for (const file of files) {
        if (!ACCEPTED_TYPES.includes(file.type.toLowerCase())) {
          toast.error(`Skipped ${file.name}: unsupported type (${file.type || 'unknown'}).`);
          continue;
        }
        if (file.size > MAX_BYTES) {
          toast.error(`Skipped ${file.name}: exceeds 15 MB limit.`);
          continue;
        }

        const formData = new FormData();
        formData.append('file', file);
        if (folder.trim()) {
          formData.append('folder', folder.trim());
        }

        try {
          const response = await fetch('/api/docs-cms/media', {
            method: 'POST',
            body: formData,
          });
          const data = (await response.json().catch(() => null)) as {
            item?: MediaAssetItem;
            error?: string;
          } | null;
          if (!response.ok || !data?.item) {
            toast.error(data?.error ?? `Failed to upload ${file.name}.`);
            continue;
          }
          const created = data.item;
          setItems((prev) => [created, ...prev.filter((existing) => existing.key !== created.key)]);
          uploadedCount += 1;
        } catch {
          toast.error(`Network error while uploading ${file.name}.`);
        }
      }

      if (uploadedCount > 0) {
        toast.success(
          uploadedCount === 1 ? 'Uploaded 1 media file.' : `Uploaded ${uploadedCount} media files.`,
        );
      }
      setUploading(false);
    },
    [folder],
  );

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragActive(false);
    if (event.dataTransfer.files.length > 0) {
      void uploadFiles(event.dataTransfer.files);
    }
  }

  async function handleCopyUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Copied asset URL.');
    } catch {
      toast.error('Clipboard permission denied. Copy the URL manually.');
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const response = await fetch(
        `/api/docs-cms/media?key=${encodeURIComponent(deleteTarget.key)}`,
        { method: 'DELETE' },
      );
      const data = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) {
        toast.error(data?.error ?? 'Failed to delete media file.');
        return;
      }
      setItems((prev) => prev.filter((item) => item.key !== deleteTarget.key));
      toast.success(`Deleted ${deleteTarget.key}.`);
      setDeleteTarget(null);
    } catch {
      toast.error('Network error while deleting media file.');
    } finally {
      setDeleting(false);
    }
  }

  const filtered = items.filter((item) => {
    if (kindFilter === 'image' && isVideo(item)) return false;
    if (kindFilter === 'video' && !isVideo(item)) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return item.key.toLowerCase().includes(q) || item.url.toLowerCase().includes(q);
    }
    return true;
  });

  return (
    <div className={styles.mediaWrap}>
      <div
        className={`${styles.dropzone} ${dragActive ? styles.dropzoneActive : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={handleDrop}
      >
        <UploadIcon size={24} style={{ color: dragActive ? '#2563eb' : '#475569' }} />
        <div>
          <strong>Drop screenshots or video clips here</strong>
          <div className={styles.labelHint} style={{ marginTop: 4 }}>
            WebP, PNG, JPEG, SVG, WebM, or MP4 · Max 15 MB per file
          </div>
        </div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            justifyContent: 'center',
          }}
        >
          <input
            type="text"
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
            placeholder="Optional folder (e.g. crm/leads)"
            aria-label="Upload folder prefix"
            className={`${styles.input} ${styles.inputCompact} ${styles.monoInput}`}
            style={{ width: 220 }}
          />
          <button
            type="button"
            className={styles.btnPrimary}
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
          >
            <UploadIcon size={15} />
            <span>{uploading ? 'Uploading…' : 'Choose files'}</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={ACCEPTED_TYPES.join(',')}
            tabIndex={-1}
            aria-hidden="true"
            style={{ display: 'none' }}
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                void uploadFiles(e.target.files);
                e.target.value = '';
              }
            }}
          />
        </div>
      </div>

      {error && (
        <div className={styles.alertError} role="alert" aria-live="assertive">
          <span>{error}</span>
        </div>
      )}

      <div className={styles.mediaToolbar}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by key or URL…"
            aria-label="Filter media files"
            className={`${styles.input} ${styles.inputCompact}`}
            style={{ width: 240 }}
          />
          <select
            value={kindFilter}
            onChange={(e) => setKindFilter(e.target.value as 'all' | 'image' | 'video')}
            aria-label="Filter by media type"
            className={`${styles.select} ${styles.selectCompact}`}
            style={{ width: 130 }}
          >
            <option value="all">All files</option>
            <option value="image">Images</option>
            <option value="video">Videos</option>
          </select>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className={styles.labelHint} role="status" aria-live="polite">
            {filtered.length} of {items.length} assets
          </span>
          <button
            type="button"
            className={`${styles.btnSecondary} ${styles.btnSmall}`}
            onClick={() => void fetchMedia()}
            disabled={loading}
          >
            Refresh
          </button>
        </div>
      </div>

      {loading ? (
        <div className={styles.emptyPane} role="status" aria-live="polite">
          <span className={styles.labelHint}>Loading media library…</span>
        </div>
      ) : filtered.length === 0 ? (
        <div className={styles.emptyPane}>
          <strong>{items.length === 0 ? 'No media uploaded yet' : 'No matching assets'}</strong>
          <span className={styles.labelHint}>
            {items.length === 0
              ? 'Upload WebP/PNG screenshots or WebM/MP4 clips above to attach them to docs.'
              : 'Try clearing the search query or switching the file type filter.'}
          </span>
        </div>
      ) : (
        <div className={styles.mediaGrid}>
          {filtered.map((item) => {
            const video = isVideo(item);
            return (
              <article key={item.key} className={styles.mediaCard}>
                <div className={styles.mediaPreview}>
                  {video ? (
                    <video
                      src={item.url}
                      controls
                      muted
                      preload="metadata"
                      aria-label={`Video preview: ${item.key}`}
                    />
                  ) : (
                    <img src={item.url} alt={item.key} loading="lazy" />
                  )}
                </div>
                <div className={styles.mediaBody}>
                  <div className={styles.mediaKey} title={item.key}>
                    {item.key}
                  </div>
                  <div className={styles.mediaMeta}>
                    <span>{item.contentType.replace('image/', '').replace('video/', '')}</span>
                    <span>{formatBytes(item.size)}</span>
                  </div>
                </div>
                <div className={styles.mediaActions}>
                  {onSelect && (
                    <button
                      type="button"
                      className={`${styles.btnPrimary} ${styles.btnSmall}`}
                      onClick={() => onSelect(item)}
                      aria-label={`Select ${item.key}`}
                    >
                      Select
                    </button>
                  )}
                  <button
                    type="button"
                    className={`${styles.btnSecondary} ${styles.btnSmall}`}
                    onClick={() => void handleCopyUrl(item.url)}
                    aria-label={`Copy URL for ${item.key}`}
                    title={`Copy URL for ${item.key}`}
                  >
                    <CopyIcon size={13} />
                    <span>Copy URL</span>
                  </button>
                  <button
                    type="button"
                    className={`${styles.btnDanger} ${styles.btnSmall} ${styles.btnIcon}`}
                    onClick={() => setDeleteTarget(item)}
                    title={`Delete ${item.key}`}
                    aria-label={`Delete ${item.key}`}
                  >
                    <TrashIcon size={14} />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <Dialog.Root
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className={styles.dialogOverlay} />
          <Dialog.Content className={styles.dialogContent}>
            <div className={styles.dialogHeader}>
              <div>
                <Dialog.Title className={styles.dialogTitle}>Delete media asset?</Dialog.Title>
                <Dialog.Description className={styles.dialogDescription}>
                  This removes <strong>{deleteTarget?.key}</strong> from docs media storage. Docs
                  referencing this URL will show a broken image or video.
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
                onClick={() => void handleConfirmDelete()}
                disabled={deleting}
              >
                {deleting ? 'Deleting…' : 'Delete file'}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
