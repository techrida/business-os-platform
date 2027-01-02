'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { Field, Input } from '@/components/portal/field';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Tooltip } from '@/components/ui/tooltip';
import { activityCreateAction, activityRecord } from '@/lib/activity-bridge';

import styles from './direct-file-upload.module.css';

export interface UploadedFileItem {
  documentId: string;
  filename: string;
  status: string;
  scannedAt: string | null;
}

interface Props {
  projectId: string;
  /** Where the scan state of a file is read (default: this project's uploads). */
  statusBase?: string;
  endpoint: string;
  label: string;
  optional?: boolean;
  hint?: string;
  error?: string;
  multiple?: boolean;
  maxFiles?: number;
  accept?: string;
  files: UploadedFileItem[];
  onChange: (files: UploadedFileItem[]) => void;
  onBusyChange?: (busy: boolean) => void;
  disabled?: boolean;
  activity?: string | undefined;
}

function fileFamily(type: string): string {
  const mime = type.toLowerCase();
  if (mime === 'application/pdf') return 'pdf';
  if (mime.startsWith('image/')) return 'image';
  return 'other';
}

/** Whether the virus scan of the file has not finished yet. */
export function isProcessing({ status }: Pick<UploadedFileItem, 'status'>): boolean {
  return status === 'quarantined' || status === 'awaiting_content';
}

function FileStatus({ status, scannedAt }: UploadedFileItem) {
  if (status === 'clean') {
    return scannedAt === null ? <Badge>Not scanned</Badge> : <Badge tone="success">Ready</Badge>;
  }
  if (isProcessing({ status })) return <Badge tone="info">Processing</Badge>;
  return <Badge tone="error">Rejected</Badge>;
}

// The scan runs after the upload answers. Ask again after these pauses, then every 2 s, for up to 2 minutes. The
// scanner itself keeps retrying for about 30 minutes, so a file still processing then gets "Check again", which asks
// for another 2 minutes without a new upload.
const POLL_PAUSES_MS = [500, 1000];
const POLL_EVERY_MS = 2000;
const POLL_FOR_MS = 120_000;
const CHECK_TIMEOUT_MS = 10_000;

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });
}

type ScanCheck = Pick<UploadedFileItem, 'status' | 'scannedAt'> | 'missing' | null;

/** Why polling stopped before a result: the portal no longer finds the file, or the scan outlasted the window. */
type Unconfirmed = 'missing' | 'slow';

/** The file's scan state; `missing` when the portal no longer finds it, null when this check failed. */
async function checkScan(url: string, signal: AbortSignal): Promise<ScanCheck> {
  const request = new AbortController();
  const stop = () => request.abort();
  signal.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, CHECK_TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: request.signal, cache: 'no-store' });
    if (response.status === 404) return 'missing';
    if (!response.ok) return null;
    const body = (await response.json()) as Record<string, unknown> | null;
    if (
      typeof body?.status !== 'string' ||
      !(body.scannedAt === null || typeof body.scannedAt === 'string')
    )
      return null;
    return { status: body.status, scannedAt: body.scannedAt };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

function fileProblem(file: File, accept?: string): string | null {
  if (file.size === 0) return 'Choose a file that contains data.';
  if (file.size > 25 * 1024 * 1024) return 'Choose a file of 25 MB or less.';
  if (!accept) return null;
  const allowed = accept
    .toLowerCase()
    .split(',')
    .some((part) => {
      const rule = part.trim();
      if (rule.startsWith('.')) return file.name.toLowerCase().endsWith(rule);
      if (rule.endsWith('/*')) return file.type.startsWith(rule.slice(0, -1));
      return file.type === rule;
    });
  return allowed ? null : 'Choose an accepted file type.';
}

export function DirectFileUpload({
  projectId,
  statusBase,
  endpoint,
  label,
  optional = false,
  hint,
  error,
  multiple = false,
  maxFiles,
  accept,
  files,
  onChange,
  onBusyChange,
  disabled = false,
  activity,
}: Props) {
  const uploadActivity = activity ?? 'pt.projects.upload';
  const uploadJobs = useRef(new Map<string, { action?: string; family: string; control: string }>());
  const picker = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [unconfirmed, setUnconfirmed] = useState<ReadonlyMap<string, Unconfirmed>>(new Map());
  // Bumped by "Check again", so the polling effect runs and restarts the file it no longer watches.
  const [round, setRound] = useState(0);
  const limit = multiple ? (maxFiles ?? Infinity) : 1;
  const full = files.length >= limit;
  const releaseBusy = useRef<(() => void) | null>(null);
  // Uploads and scan results arrive after renders; each applies to the newest list, not the one it started with.
  const latest = useRef(files);
  const changed = useRef(onChange);
  useLayoutEffect(() => {
    latest.current = files;
    changed.current = onChange;
  });
  const polls = useRef(new Map<string, AbortController>());
  const waiting = files
    .filter(isProcessing)
    .map((file) => file.documentId)
    .join(' ');
  useEffect(() => {
    const ids = new Set(waiting ? waiting.split(' ') : []);
    for (const [id, poll] of polls.current) {
      if (ids.has(id)) continue;
      poll.abort();
      polls.current.delete(id);
    }
    async function watch(documentId: string, signal: AbortSignal) {
      const base = statusBase ?? `/api/projects/${encodeURIComponent(projectId)}/uploads`;
      const url = `${base}/${encodeURIComponent(documentId)}`;
      const deadline = Date.now() + POLL_FOR_MS;
      for (let attempt = 0; ; attempt++) {
        await pause(POLL_PAUSES_MS[attempt] ?? POLL_EVERY_MS, signal);
        if (signal.aborted) return;
        const scan = await checkScan(url, signal);
        if (signal.aborted) return;
        if (scan && scan !== 'missing' && !isProcessing(scan)) {
          const job = uploadJobs.current.get(documentId);
          if (job) {
            uploadJobs.current.delete(documentId);
            const clean = scan.status === 'clean';
            activityRecord('job', clean ? 'completed' : 'failed', {
              ...(job.action ? { action: job.action } : {}),
              control: job.control,
              detail: {
                ...(clean ? { outcome: 'ready' } : { reason: 'quarantined' }),
                family: job.family,
              },
            });
          }
          const next = latest.current.map((file) =>
            file.documentId === documentId ? { ...file, ...scan } : file,
          );
          latest.current = next;
          changed.current(next);
          return;
        }
        if (scan === 'missing' || Date.now() >= deadline) {
          const reason = scan === 'missing' ? 'missing' : 'slow';
          setUnconfirmed((ids) => new Map(ids).set(documentId, reason));
          return;
        }
      }
    }
    for (const id of ids) {
      if (polls.current.has(id)) continue;
      const poll = new AbortController();
      polls.current.set(id, poll);
      void watch(id, poll.signal);
    }
  }, [waiting, projectId, statusBase, round]);
  useEffect(() => {
    const running = polls.current;
    return () => {
      request.current?.abort();
      releaseBusy.current?.();
      for (const poll of running.values()) poll.abort();
      running.clear();
    };
  }, []);

  function checkAgain(documentId: string) {
    polls.current.get(documentId)?.abort();
    polls.current.delete(documentId);
    setUnconfirmed((ids) => {
      const next = new Map(ids);
      next.delete(documentId);
      return next;
    });
    setRound((n) => n + 1);
  }

  async function upload(selection: File[]) {
    if (disabled || request.current || selection.length === 0) return;
    setProblem('');
    if (selection.length + files.length > limit) {
      setProblem(
        limit === 1 ? 'Choose one file at a time.' : `You can attach up to ${limit} files.`,
      );
      return;
    }
    for (const file of selection) {
      const reason = fileProblem(file, accept);
      if (reason) {
        setProblem(`${file.name}: ${reason}`);
        return;
      }
    }
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    onBusyChange?.(true);
    releaseBusy.current = () => onBusyChange?.(false);
    try {
      for (const file of selection) {
        const family = fileFamily(file.type);
        const action = activityCreateAction() ?? undefined;
        activityRecord('job', 'queued', {
          ...(action ? { action } : {}),
          control: uploadActivity,
          detail: { trigger: 'upload', family },
        });
        let response: Response;
        try {
          response = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'content-type': file.type || 'application/octet-stream',
              'x-file-name': encodeURIComponent(file.name),
            },
            body: file,
            signal: controller.signal,
          });
        } catch (err) {
          if (!controller.signal.aborted) {
            activityRecord('job', 'failed', {
              ...(action ? { action } : {}),
              control: uploadActivity,
              detail: { reason: 'network', family },
            });
          }
          throw err;
        }
        const item = (await response.json().catch(() => null)) as Record<string, unknown> | null;
        if (controller.signal.aborted) return;
        if (
          !response.ok ||
          typeof item?.documentId !== 'string' ||
          typeof item.filename !== 'string' ||
          typeof item.status !== 'string' ||
          !(item.scannedAt === null || typeof item.scannedAt === 'string')
        ) {
          activityRecord('job', 'failed', {
            ...(action ? { action } : {}),
            control: uploadActivity,
            detail: { reason: response.status === 413 ? 'too_large' : 'refused', family },
          });
          setProblem(
            `${file.name}: ${typeof item?.error === 'string' ? item.error : 'The upload failed. Try again.'}`,
          );
          return;
        }
        const { documentId, filename, status, scannedAt } = item;
        uploadJobs.current.set(documentId, {
          ...(action ? { action } : {}),
          family,
          control: uploadActivity,
        });
        // The upload answered; the scan job continues until watch() reads its terminal state.
        if (!isProcessing({ status })) {
          const clean = status === 'clean';
          uploadJobs.current.delete(documentId);
          activityRecord('job', clean ? 'completed' : 'failed', {
            ...(action ? { action } : {}),
            control: uploadActivity,
            detail: {
              ...(clean ? { outcome: 'ready' } : { reason: 'quarantined' }),
              family,
            },
          });
        }
        const uploaded = [...latest.current, { documentId, filename, status, scannedAt }];
        latest.current = uploaded;
        onChange(uploaded);
      }
    } catch {
      if (!controller.signal.aborted)
        setProblem('The upload failed. Check your connection and try again.');
    } finally {
      request.current = null;
      releaseBusy.current = null;
      if (!controller.signal.aborted) {
        setBusy(false);
        onBusyChange?.(false);
      }
    }
  }

  return (
    <div className={styles.upload}>
      <Field
        label={label}
        optional={optional}
        hint={hint}
        error={problem ? <span role="alert">{problem}</span> : error}
      >
        {(control) => (
          <div
            className={styles.drop}
            data-activity-file-drop={uploadActivity}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              void upload(Array.from(event.dataTransfer.files));
            }}
          >
            <Input
              {...control}
              ref={picker}
              type="file"
              hidden
              accept={accept}
              multiple={multiple}
              disabled={disabled || busy || full}
              {...{ 'data-activity': uploadActivity }}
              onChange={(event) => {
                const selection = Array.from(event.currentTarget.files ?? []);
                event.currentTarget.value = '';
                void upload(selection);
              }}
            />
            <span role="status">{busy ? 'Uploading…' : 'Drop a file here'}</span>
            <Button
              variant="secondary"
              size="small"
              aria-describedby={control['aria-describedby']}
              disabled={disabled || busy || full}
              activity={`${uploadActivity}.select`}
              onClick={() => picker.current?.click()}
            >
              Upload
            </Button>
          </div>
        )}
      </Field>
      {files.length > 0 && (
        <ul className={styles.files} aria-label="Uploaded files">
          {files.map((file) => (
            <li key={file.documentId} className={styles.row}>
              <span className={styles.filename}>{file.filename}</span>
              <FileStatus {...file} />
              <Tooltip content={`Remove ${file.filename}`}>
                <Button
                  variant="ghost"
                  size="small"
                  aria-label={`Remove ${file.filename}`}
                  disabled={disabled || busy}
                  onClick={() => {
                    setProblem('');
                    onChange(latest.current.filter((item) => item.documentId !== file.documentId));
                  }}
                >
                  <Icon name="x" size={16} />
                </Button>
              </Tooltip>
            </li>
          ))}
        </ul>
      )}
      {files
        .filter((file) => unconfirmed.has(file.documentId))
        .map((file) =>
          unconfirmed.get(file.documentId) === 'slow' ? (
            <p key={file.documentId} role="status" className={styles.slow}>
              Checking {file.filename} is taking longer than usual. It can take up to 30 minutes.
              <Button
                variant="secondary"
                size="small"
                disabled={disabled}
                onClick={() => checkAgain(file.documentId)}
              >
                Check again
              </Button>
            </p>
          ) : (
            <p key={file.documentId} role="alert" className={styles.problem}>
              We could not finish checking {file.filename}. Remove it and upload it again.
            </p>
          ),
        )}
    </div>
  );
}
