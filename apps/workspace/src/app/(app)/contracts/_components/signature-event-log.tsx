import type { SignatureEventDto } from '@bos/contracts';

import styles from './contracts.module.css';

function sentence(event: SignatureEventDto): string {
  const signer = event.signerName ?? 'A signer';
  switch (event.kind) {
    case 'created':
      return 'Request created by ' + event.actorName;
    case 'sent':
      return 'Sent for signature by ' + event.actorName;
    case 'viewed':
      return signer + ' opened the contract';
    case 'code_sent':
      return 'A signing code was sent to ' + signer;
    case 'signed':
      return signer + ' signed';
    case 'declined':
      return signer + ' declined';
    case 'reminded':
      return 'A reminder was sent to ' + signer;
    case 'expired':
      return 'The request expired';
    case 'voided':
      return 'Voided by ' + event.actorName;
    case 'completed':
      return 'Signed by everyone';
    case 'provider_event':
      return 'The executed copy was made';
  }
}

function formatTime(value: string): string {
  return new Intl.DateTimeFormat('en', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Kathmandu',
  }).format(new Date(value));
}

export function SignatureEventLog({ events }: { events: SignatureEventDto[] }) {
  if (events.length === 0) return <p className={styles.status}>No activity yet.</p>;
  return (
    <ol className={styles.eventList}>
      {events.map((event) => (
        <li className={styles.eventItem} key={event.id}>
          <time dateTime={event.at}>{formatTime(event.at)}</time>
          <span>{sentence(event)}</span>
        </li>
      ))}
    </ol>
  );
}
