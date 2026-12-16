import { PAYROLL_REPORT_KEYS, PAYROLL_REPORT_TITLES } from '@bos/contracts';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { Panel } from '@/components/ui/panel';

export function ReportLinks({ runId }: { runId: string }): ReactNode {
  return (
    <Panel title="Reports">
      <ul style={{ display: 'grid', gap: 8, listStyle: 'none', padding: 0, margin: 0 }}>
        {PAYROLL_REPORT_KEYS.map((key) => (
          <li key={key}>
            <Link href={`/payroll/reports?runId=${runId}&key=${key}`}>
              {PAYROLL_REPORT_TITLES[key]}
            </Link>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
