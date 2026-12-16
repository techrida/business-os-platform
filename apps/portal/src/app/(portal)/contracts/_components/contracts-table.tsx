import type { PortalContractListItem, PortalDisplay } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';

import styles from '@/components/portal/quotation.module.css';
import { Badge } from '@/components/ui/badge';
import { displayFormat } from '@/lib/display';

import { CONTRACT_STATE_LABELS, CONTRACT_STATE_TONES } from './contract-state';

export function ContractsTable({
  items,
  display,
}: {
  items: readonly PortalContractListItem[];
  display?: PortalDisplay;
}) {
  const { day } = displayFormat(display);
  const when = (value: string | null) =>
    value === null ? '—' : day(kathmanduDateString(new Date(value)));

  return (
    <div className={styles.tableFrame}>
      <table className={styles.table}>
        <caption className={styles.visuallyHidden}>Your contracts</caption>
        <thead>
          <tr>
            <th scope="col">Number</th>
            <th scope="col">Title</th>
            <th scope="col">Status</th>
            <th scope="col">Sent</th>
            <th scope="col">Signed</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id}>
              <th scope="row">
                <a className={styles.rowLink} href={`/contracts/${item.id}`}>
                  {item.number}
                </a>
              </th>
              <td>{item.title}</td>
              <td>
                <Badge tone={CONTRACT_STATE_TONES[item.state]}>
                  {CONTRACT_STATE_LABELS[item.state]}
                </Badge>
              </td>
              <td className={styles.nowrap}>{when(item.sentAt)}</td>
              <td className={styles.nowrap}>{when(item.signedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
