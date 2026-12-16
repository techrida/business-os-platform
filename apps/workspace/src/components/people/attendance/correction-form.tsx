'use client';

import {
  ATTENDANCE_CORRECTION_KINDS,
  type AttendanceCorrectionDto,
  type AttendanceCorrectionInput,
} from '@bos/contracts';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import {
  saveCorrectionDraftAction,
  submitCorrectionAction,
} from '@/app/(app)/attendance/corrections/actions';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { DateTimePicker } from '@/components/ui/date-time-picker';
import { EmployeePicker, type EmployeeOption } from '@/components/ui/employee-picker';
import { Field, Textarea } from '@/components/ui/field';
import { PhoneTaskLayout } from '@/components/ui/phone-task-layout';
import { Select } from '@/components/ui/select';
import { toast } from '@/components/ui/toast';

import { ATTENDANCE_CORRECTION_KIND_LABELS } from '../labels/attendance-periods';
import { isoToKathmanduLocal, kathmanduLocalToIso } from './correction-times';

export interface CorrectionFormProps {
  correction: AttendanceCorrectionDto | null;
  employees: readonly EmployeeOption[] | null;
  defaultEmployeeId: string | null;
  defaultDate: string;
  today: string;
  title: string;
  backHref: string;
}

export function CorrectionForm({
  correction,
  employees,
  defaultEmployeeId,
  defaultDate,
  today,
  title,
  backHref,
}: CorrectionFormProps): React.JSX.Element {
  const router = useRouter();
  const [id, setId] = useState<string | null>(correction?.id ?? null);
  const [version, setVersion] = useState<number | null>(correction?.version ?? null);
  const [employeeId, setEmployeeId] = useState(correction?.employee.id ?? defaultEmployeeId ?? '');
  const [workDate, setWorkDate] = useState(correction?.workDate ?? defaultDate);
  const [kind, setKind] = useState<AttendanceCorrectionInput['kind']>(
    correction?.kind ?? 'missed_punch',
  );
  const [inValue, setInValue] = useState(isoToKathmanduLocal(correction?.requestedIn ?? null));
  const [outValue, setOutValue] = useState(isoToKathmanduLocal(correction?.requestedOut ?? null));
  const [reason, setReason] = useState(correction?.reason ?? '');
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const [fileAttached, setFileAttached] = useState(false);
  const [filesAttached, setFilesAttached] = useState(correction?.evidenceDocumentIds.length ?? 0);
  const [submitKey] = useState(() => crypto.randomUUID());

  const persist = async (): Promise<AttendanceCorrectionDto | null> => {
    const result = await saveCorrectionDraftAction({
      id,
      expectedVersion: version,
      correction: {
        ...(employees !== null && employeeId !== '' ? { employeeId } : {}),
        workDate,
        kind,
        requestedIn: kathmanduLocalToIso(inValue),
        requestedOut: kathmanduLocalToIso(outValue),
        reason,
      },
    });
    if (!result.ok) {
      setMessage(result.message);
      return null;
    }
    setId(result.correction.id);
    setVersion(result.correction.version);
    return result.correction;
  };

  const save = async () => {
    setPending(true);
    setMessage('');
    const wasNew = id === null;
    const saved = await persist();
    if (saved) {
      toast.success('Draft saved.');
      if (wasNew) router.replace(`/attendance/corrections/${saved.id}`);
    }
    setPending(false);
  };

  const submit = async () => {
    setPending(true);
    setMessage('');
    const saved = await persist();
    if (saved) {
      const result = await submitCorrectionAction({
        id: saved.id,
        expectedVersion: saved.version,
        key: submitKey,
      });
      if (result.ok) {
        router.push(`/attendance/corrections/${saved.id}`);
        router.refresh();
      } else setMessage(result.message);
    }
    setPending(false);
  };

  const attachEvidence = async (file: File | undefined) => {
    if (!file) return;
    setPending(true);
    setMessage('');
    const saved = id === null ? await persist() : { id };
    if (!saved) {
      setPending(false);
      return;
    }
    try {
      const response = await fetch(`/api/attendance/corrections/${saved.id}/evidence`, {
        method: 'POST',
        headers: { 'content-type': file.type, 'x-file-name': encodeURIComponent(file.name) },
        body: file,
      });
      if (!response.ok) {
        const result = (await response.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        setMessage(result?.error?.message ?? 'The file could not be uploaded.');
      } else {
        setFileAttached(true);
        setFilesAttached((count) => count + 1);
      }
    } catch {
      setMessage('The file could not be uploaded.');
    }
    setPending(false);
  };

  const kindOptions = ATTENDANCE_CORRECTION_KINDS.map((value) => ({
    value,
    label: ATTENDANCE_CORRECTION_KIND_LABELS[value],
  }));
  const needsBothTimes = kind === 'remote_work' || kind === 'on_duty';

  return (
    <PhoneTaskLayout
      title={title}
      backHref={backHref}
      primaryAction={
        <Button onClick={() => void submit()} disabled={pending}>
          Submit
        </Button>
      }
    >
      {message ? (
        <Alert tone="error" role="alert">
          {message}
        </Alert>
      ) : null}
      {employees !== null ? (
        <Field label="Employee">
          {(control) => (
            <EmployeePicker
              {...control}
              employees={employees}
              value={employeeId}
              onChange={setEmployeeId}
              disabled={id !== null}
            />
          )}
        </Field>
      ) : null}
      <Field label="Day">
        {(control) => (
          <DatePicker
            {...control}
            name="workDate"
            max={today}
            value={workDate}
            onChange={setWorkDate}
          />
        )}
      </Field>
      <Field label="Kind" hint={needsBothTimes ? 'Give the start and the end time.' : undefined}>
        {(control) => (
          <Select
            {...control}
            name="kind"
            options={kindOptions}
            value={kind}
            onChange={(event) => setKind(event.target.value as AttendanceCorrectionInput['kind'])}
          />
        )}
      </Field>
      <Field label="Check-in time" hint="Kathmandu time.">
        {(control) => (
          <DateTimePicker {...control} name="requestedIn" value={inValue} onChange={setInValue} />
        )}
      </Field>
      <Field label="Check-out time" hint="Kathmandu time.">
        {(control) => (
          <DateTimePicker
            {...control}
            name="requestedOut"
            value={outValue}
            onChange={setOutValue}
          />
        )}
      </Field>
      <Field label="Reason">
        {(control) => (
          <Textarea
            {...control}
            name="reason"
            maxLength={1000}
            required
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        )}
      </Field>
      <section>
        <h2>Evidence</h2>
        <label>
          File{' '}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp,application/pdf"
            disabled={pending}
            onChange={(event) => void attachEvidence(event.target.files?.[0])}
          />
        </label>
        {fileAttached ? <p>File attached</p> : null}
        {filesAttached > 0 ? <p>Files attached: {filesAttached}</p> : null}
      </section>
      <Button variant="secondary" disabled={pending} onClick={() => void save()}>
        Save draft
      </Button>
    </PhoneTaskLayout>
  );
}
