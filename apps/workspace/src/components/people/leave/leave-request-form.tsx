'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { LeaveRequestDto, LeaveRequestInput, LeaveRequestPreviewDto } from '@bos/contracts';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/alert';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Textarea } from '@/components/ui/field';
import { Select } from '@/components/ui/select';
import { PhoneTaskLayout } from '@/components/ui/phone-task-layout';
import { EmployeePicker, type EmployeeOption } from '@/components/ui/employee-picker';
import { toast } from '@/components/ui/toast';
import { LEAVE_DAY_PART_LABELS } from '../labels/leave';
import { LeaveDayCount } from './leave-day-count';
import {
  previewLeaveAction,
  saveLeaveDraftAction,
  submitLeaveAction,
} from '@/app/(app)/leave/actions';

export interface LeaveTypeOption {
  id: string;
  name: string;
  paid: boolean;
}
export function LeaveRequestForm({
  request,
  types,
  employees,
  today,
  title,
  backHref,
}: {
  request: LeaveRequestDto | null;
  types: readonly LeaveTypeOption[];
  employees: readonly EmployeeOption[] | null;
  today: string;
  title: string;
  backHref: string;
}) {
  const router = useRouter();
  const [id, setId] = useState(request?.id ?? null);
  const [version, setVersion] = useState(request?.version ?? null);
  const [leaveTypeId, setType] = useState(request?.leaveTypeId ?? types[0]?.id ?? '');
  const [employeeId, setEmployee] = useState(request?.employee.id ?? '');
  const [startDate, setStart] = useState(request?.startDate ?? today);
  const [endDate, setEnd] = useState(request?.endDate ?? today);
  const [startPart, setStartPart] = useState<LeaveRequestInput['startPart']>(
    request?.startPart ?? 'full',
  );
  const [endPart, setEndPart] = useState<LeaveRequestInput['endPart']>(request?.endPart ?? 'full');
  const [reason, setReason] = useState(request?.reason ?? '');
  const [preview, setPreview] = useState<LeaveRequestPreviewDto | null>(null);
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const [paperAttached, setPaperAttached] = useState(false);
  const [submitKey] = useState(() => crypto.randomUUID());
  const input = useMemo<LeaveRequestInput>(
    () => ({
      ...(employeeId ? { employeeId } : {}),
      leaveTypeId,
      startDate,
      endDate,
      startPart,
      endPart: startDate === endDate ? startPart : endPart,
      reason: reason || null,
    }),
    [employeeId, leaveTypeId, startDate, endDate, startPart, endPart, reason],
  );
  useEffect(() => {
    if (!leaveTypeId || !startDate || !endDate) return;
    const timer = setTimeout(() => {
      void previewLeaveAction(input).then((result) => {
        if (result.ok) setPreview(result.preview);
      });
    }, 400);
    return () => clearTimeout(timer);
  }, [input, leaveTypeId, startDate, endDate]);
  const persist = async () => {
    const result = await saveLeaveDraftAction({ id, expectedVersion: version, request: input });
    if (!result.ok) {
      setMessage(result.message);
      return null;
    }
    setId(result.request.id);
    setVersion(result.request.version);
    return result.request;
  };
  const save = async () => {
    setPending(true);
    const saved = await persist();
    if (saved) {
      toast.success('Draft saved.');
      if (!request) router.replace(`/leave/${saved.id}`);
    }
    setPending(false);
  };
  const submit = async () => {
    setPending(true);
    setMessage('');
    const saved = await persist();
    if (saved) {
      const result = await submitLeaveAction({
        id: saved.id,
        expectedVersion: saved.version,
        key: submitKey,
      });
      if (result.ok) {
        router.push(`/leave/${saved.id}`);
        router.refresh();
      } else setMessage(result.message);
    }
    setPending(false);
  };
  const attachPaper = async (file: File | undefined) => {
    if (!file) return;
    setPending(true);
    setMessage('');
    const saved = id === null ? await persist() : { id, version: version ?? 0 };
    if (!saved) {
      setPending(false);
      return;
    }
    try {
      const response = await fetch(`/api/leave/requests/${saved.id}/evidence`, {
        method: 'POST',
        headers: { 'content-type': file.type, 'x-file-name': encodeURIComponent(file.name) },
        body: file,
      });
      if (!response.ok) {
        const result = (await response.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        setMessage(result?.error?.message ?? 'The paper could not be uploaded.');
      } else setPaperAttached(true);
    } catch {
      setMessage('The paper could not be uploaded.');
    }
    setPending(false);
  };
  const options = Object.entries(LEAVE_DAY_PART_LABELS).map(([value, label]) => ({ value, label }));
  return (
    <PhoneTaskLayout
      title={title}
      backHref={backHref}
      primaryAction={
        <Button onClick={() => void submit()} disabled={pending || !leaveTypeId}>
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
              onChange={setEmployee}
            />
          )}
        </Field>
      ) : null}
      <Field label="Leave type">
        {(control) => (
          <Select
            {...control}
            options={types.map((t) => ({ value: t.id, label: t.name }))}
            value={leaveTypeId}
            onChange={(e) => setType(e.target.value)}
          />
        )}
      </Field>
      <Field label="From">
        {(control) => <DatePicker {...control} value={startDate} onChange={setStart} required />}
      </Field>
      <Field label="Part of day">
        {(control) => (
          <Select
            {...control}
            options={options}
            value={startPart}
            onChange={(e) => setStartPart(e.target.value as LeaveRequestInput['startPart'])}
          />
        )}
      </Field>
      <Field label="To">
        {(control) => <DatePicker {...control} value={endDate} onChange={setEnd} required />}
      </Field>
      {endDate > startDate ? (
        <Field label="Part of last day">
          {(control) => (
            <Select
              {...control}
              options={options}
              value={endPart}
              onChange={(e) => setEndPart(e.target.value as LeaveRequestInput['endPart'])}
            />
          )}
        </Field>
      ) : null}
      <Field label="Reason" optional>
        {(control) => (
          <Textarea
            {...control}
            maxLength={2000}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        )}
      </Field>
      <LeaveDayCount
        preview={preview}
        paid={types.find((t) => t.id === leaveTypeId)?.paid ?? false}
      />
      {preview?.evidenceRequired ? (
        <section>
          <h2>Evidence</h2>
          {preview.evidenceUploadAllowed ? (
            <>
              <label>
                Paper{' '}
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,application/pdf"
                  disabled={pending}
                  onChange={(event) => void attachPaper(event.target.files?.[0])}
                />
              </label>
              {paperAttached ? <p>Paper attached</p> : null}
            </>
          ) : (
            <p>Show the paper to HR. No file is stored.</p>
          )}
        </section>
      ) : null}
      <Button variant="secondary" disabled={pending} onClick={() => void save()}>
        Save draft
      </Button>
    </PhoneTaskLayout>
  );
}
