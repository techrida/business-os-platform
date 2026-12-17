import type { GoLiveItemState, PeopleGoLiveDto } from '@bos/contracts';

import { Badge } from '@/components/ui/badge';
import { LinkButton } from '@/components/ui/button';

import styles from './go-live-list.module.css';

export const GO_LIVE_STATE_LABEL: Readonly<Record<GoLiveItemState, string>> = {
  empty: 'Empty',
  not_confirmed: 'Not confirmed',
  ok: 'Done',
};

const TONE: Readonly<Record<GoLiveItemState, 'success' | 'warning' | 'error'>> = {
  empty: 'error',
  not_confirmed: 'warning',
  ok: 'success',
};

export function GoLiveList({ checklist }: { checklist: PeopleGoLiveDto }): React.JSX.Element {
  return (
    <section aria-label="Go-live checklist">
      <h2>
        {checklist.ready
          ? 'Ready. An adviser must still confirm the values.'
          : 'Not ready for real use'}
      </h2>
      <ul className={styles.list}>
        {checklist.items.map((item) => (
          <li className={styles.row} key={item.key}>
            <span className={styles.label}>{item.label}</span>
            <Badge tone={TONE[item.state]}>{GO_LIVE_STATE_LABEL[item.state]}</Badge>
            {!item.blocksGoLive ? <span>Optional</span> : null}
            {item.state !== 'ok' ? (
              <LinkButton href={item.href} variant="secondary" size="small">
                Open
              </LinkButton>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
