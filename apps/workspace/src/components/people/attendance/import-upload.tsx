'use client';

import {
  ATTENDANCE_IMPORT_FORMATS,
  ATTENDANCE_IMPORT_MAX_BYTES,
  type AttendanceDeviceDto,
} from '@bos/contracts';
import { useRef, useState, type DragEvent } from 'react';

import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Select } from '@/components/ui/field';

import { ATTENDANCE_IMPORT_FORMAT_LABELS } from '../labels/attendance';
import styles from './attendance-admin.module.css';

// The upload form of the attendance imports page (P7 unit H17; chief ruling on UIP-FORM-001):
// choosing or dropping a file starts the upload at once, once the device and the format are known.
// The form posts the same multipart fields a browser would send with JavaScript off; the route
// re-checks the origin, the session, the device, the format and the size, and the API parses the
// bytes into a preview. The preview is stored on the batch row; only Commit adds the raw punches.

export interface ImportUploadProps {
  devices: readonly AttendanceDeviceDto[];
  error?: string | undefined;
}

/** The size sentence of section 9d, the same the route shows for a file over the limit. */
const TOO_LARGE = 'The file is larger than 2 MB. Split it and upload the parts one by one.';
const HINT = 'Up to 2 MB. Upload creates a preview. Commit adds the attendance records.';

export function ImportUpload(props: ImportUploadProps): React.JSX.Element {
  return (
    <div className={styles.upload}>
      {props.error ? (
        <p role="alert" className={styles.alert}>
          {props.error}
        </p>
      ) : null}
      {props.devices.length === 0 ? (
        <EmptyState
          title="No active device"
          headingLevel={3}
          action={
            <LinkButton href="/settings/people/attendance" variant="secondary">
              Open attendance settings
            </LinkButton>
          }
        >
          Add a device in Settings &gt; People &gt; Attendance first.
        </EmptyState>
      ) : (
        <UploadForm devices={props.devices} />
      )}
    </div>
  );
}

function UploadForm({ devices }: { devices: readonly AttendanceDeviceDto[] }): React.JSX.Element {
  const form = useRef<HTMLFormElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  // Set before the one automatic submit, so no later change can start a second request.
  const sent = useRef(false);
  const [pending, setPending] = useState(false);
  const [refused, setRefused] = useState<string | undefined>(undefined);

  /** Submits the form once, when the device, the format and a usable file are all in it. */
  const send = () => {
    const target = form.current;
    if (!target || sent.current) return;
    const data = new FormData(target);
    const rawDeviceId = data.get('deviceId');
    const rawFormat = data.get('format');
    const deviceId = typeof rawDeviceId === 'string' ? rawDeviceId : '';
    const format = typeof rawFormat === 'string' ? rawFormat : '';
    // The input holds what the form will post, whether the file was chosen or dropped onto it.
    const file = fileInput.current?.files?.[0] ?? null;
    if (file === null || file.name === '') return;
    if (!deviceId || !format) return;
    if (file.size === 0) {
      setRefused('Choose a file to upload.');
      return;
    }
    if (file.size > ATTENDANCE_IMPORT_MAX_BYTES) {
      setRefused(TOO_LARGE);
      return;
    }
    setRefused(undefined);
    sent.current = true;
    setPending(true);
    target.requestSubmit();
  };

  const onFileChange = () => send();

  // A dropped file replaces the input's selection, so the multipart body carries it.
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    const input = fileInput.current;
    const files = event.dataTransfer.files;
    if (input === null || files.length === 0) return;
    try {
      input.files = files;
    } catch {
      // A browser that refuses the assignment leaves the file chooser as the way in.
      return;
    }
    send();
  };

  return (
    <form
      ref={form}
      noValidate
      method="post"
      action="/attendance/imports/upload"
      encType="multipart/form-data"
      className={styles.form}
      aria-busy={pending || undefined}
    >
      {refused ? (
        <p role="alert" className={styles.alert}>
          {refused}
        </p>
      ) : null}
      <Field label="Device">
        {(control) => (
          <Select name="deviceId" required {...control} onChange={send}>
            {devices.map((device) => (
              <option key={device.id} value={device.id}>
                {device.name} ({device.serialNo})
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="File format">
        {(control) => (
          <Select name="format" required {...control} onChange={send}>
            {ATTENDANCE_IMPORT_FORMATS.map((format) => (
              <option key={format} value={format}>
                {ATTENDANCE_IMPORT_FORMAT_LABELS[format]}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="File" hint={HINT}>
        {(control) => (
          <div
            className={styles.drop}
            role="group"
            aria-labelledby={control['aria-labelledby']}
            onDragOver={(event) => event.preventDefault()}
            onDrop={onDrop}
          >
            <input
              ref={fileInput}
              type="file"
              name="file"
              required
              className={styles.file}
              {...control}
              onChange={onFileChange}
            />
            <p className={styles.dropHint}>or drop the file here</p>
          </div>
        )}
      </Field>
      {pending ? (
        <p role="status" className={styles.muted}>
          Uploading…
        </p>
      ) : null}
      {/* Without JavaScript there is no automatic submit, so an ordinary button still sends the form.
          It is written as HTML inside <noscript>: a scripting browser treats that content as text, so
          this button never joins the hydrated tree and never appears beside the automatic upload. */}
      <noscript
        dangerouslySetInnerHTML={{ __html: '<button type="submit">Upload file</button>' }}
      />
    </form>
  );
}
