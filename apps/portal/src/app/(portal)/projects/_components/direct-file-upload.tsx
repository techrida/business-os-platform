'use client';

import { useEffect, useRef, useState } from 'react';

import { Field, Input } from '@/components/portal/field';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Tooltip } from '@/components/ui/tooltip';

import styles from './direct-file-upload.module.css';

export interface UploadedFileItem {
  documentId: string;
  filename: string;
  status: string;
  scannedAt: string | null;
}

interface Props {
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
}

function FileStatus({ status, scannedAt }: UploadedFileItem) {
  if (status === 'clean') {
    return scannedAt === null ? <Badge>Not scanned</Badge> : <Badge tone="success">Ready</Badge>;
  }
  if (status === 'quarantined') return <Badge tone="info">Processing</Badge>;
  return <Badge tone="error">Rejected</Badge>;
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
}: Props) {
  const picker = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const limit = multiple ? (maxFiles ?? Infinity) : 1;
  const full = files.length >= limit;
  const releaseBusy = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      request.current?.abort();
      releaseBusy.current?.();
    },
    [],
  );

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
    let uploaded = files;
    try {
      for (const file of selection) {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'content-type': file.type || 'application/octet-stream',
            'x-file-name': encodeURIComponent(file.name),
          },
          body: file,
          signal: controller.signal,
        });
        const item = (await response.json().catch(() => null)) as Record<string, unknown> | null;
        if (controller.signal.aborted) return;
        if (
          !response.ok ||
          typeof item?.documentId !== 'string' ||
          typeof item.filename !== 'string' ||
          typeof item.status !== 'string' ||
          !(item.scannedAt === null || typeof item.scannedAt === 'string')
        ) {
          setProblem(
            `${file.name}: ${typeof item?.error === 'string' ? item.error : 'The upload failed. Try again.'}`,
          );
          return;
        }
        const { documentId, filename, status, scannedAt } = item;
        uploaded = [...uploaded, { documentId, filename, status, scannedAt }];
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
                    onChange(files.filter((item) => item.documentId !== file.documentId));
                  }}
                >
                  <Icon name="x" size={16} />
                </Button>
              </Tooltip>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
