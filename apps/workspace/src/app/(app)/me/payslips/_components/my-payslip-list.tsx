import type { MyPayslipDto } from '@bos/contracts';

import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { money } from '@/lib/kernel-format';

import { OpenPayslipButton } from './open-payslip-button';

export function MyPayslipList({ rows }: { rows: readonly MyPayslipDto[] }) {
  return (
    <ul
      style={{
        listStyle: 'none',
        padding: 0,
        margin: 0,
        display: 'grid',
        gap: 16,
        gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))',
      }}
    >
      {rows.map((row) => (
        <li key={row.id}>
          <Card>
            <div style={{ display: 'grid', gap: 8 }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <h2 style={{ margin: 0 }}>{row.periodName}</h2>
                <Badge tone={row.paid ? 'success' : 'neutral'}>
                  {row.paid ? 'Paid' : 'Not paid yet'}
                </Badge>
              </div>
              <p style={{ margin: 0 }}>Net pay {money(row.net)}</p>
              <p style={{ margin: 0 }}>Gross pay {money(row.gross)}</p>
              <p style={{ margin: 0 }}>Deductions {money(row.deductions)}</p>
              <div>
                <OpenPayslipButton id={row.id} ready={row.documentReady} />
              </div>
            </div>
          </Card>
        </li>
      ))}
    </ul>
  );
}
