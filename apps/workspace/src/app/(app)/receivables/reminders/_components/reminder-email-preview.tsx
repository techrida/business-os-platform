import type { ReminderPreview } from '@bos/contracts';
import { Panel } from '@/components/ui/panel';
import styles from '../reminders.module.css';

export function ReminderEmailPreview({ preview }: { preview: ReminderPreview | null }) {
  return (
    <Panel title="Email preview">
      {preview === null ? (
        <p>The preview is not available.</p>
      ) : (
        <>
          <p>Subject: {preview.subject}</p>
          <pre className={styles.previewText}>{preview.text}</pre>
        </>
      )}
      <p className={styles.previewNote}>
        Sample customer and invoices. Real emails list the customer’s own invoices.
      </p>
    </Panel>
  );
}
