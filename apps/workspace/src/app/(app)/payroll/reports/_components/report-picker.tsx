'use client';

import {
  PAYROLL_REPORT_KEYS,
  PAYROLL_REPORT_TITLES,
  type PayrollReportKey,
} from '@bos/contracts';
import { useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { Field, Select } from '@/components/ui/field';

export function ReportPicker(props: {
  runs: readonly { id: string; label: string }[];
  current: { key: PayrollReportKey; runId?: string };
}): ReactNode {
  const router = useRouter();
  const [key, setKey] = useState<PayrollReportKey>(props.current.key);
  const [runId, setRunId] = useState(props.current.runId ?? props.runs[0]?.id ?? '');

  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <form
        noValidate
        method="get"
        action="/payroll/reports"
        onSubmit={(event) => {
          event.preventDefault();
          const params = new URLSearchParams();
          params.set('key', key);
          if (runId !== '') params.set('runId', runId);
          router.push(`/payroll/reports?${params.toString()}`);
        }}
        style={{
          display: 'grid',
          gap: 12,
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          alignItems: 'end',
        }}
      >
        <Field label="Report">
          {(control) => (
            <Select
              {...control}
              name="key"
              value={key}
              onChange={(event) => setKey(event.target.value as PayrollReportKey)}
            >
              {PAYROLL_REPORT_KEYS.map((reportKey) => (
                <option key={reportKey} value={reportKey}>
                  {PAYROLL_REPORT_TITLES[reportKey]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Run">
          {(control) => (
            <Select
              {...control}
              name="runId"
              value={runId}
              disabled={props.runs.length === 0}
              onChange={(event) => setRunId(event.target.value)}
            >
              {props.runs.length === 0 ? (
                <option value="">No locked run</option>
              ) : (
                props.runs.map((run) => (
                  <option key={run.id} value={run.id}>
                    {run.label}
                  </option>
                ))
              )}
            </Select>
          )}
        </Field>
        <div>
          <Button type="submit">Show</Button>
        </div>
      </form>
      {props.runs.length === 0 ? (
        <p>Open the outputs of a locked run to choose it.</p>
      ) : null}
    </div>
  );
}
