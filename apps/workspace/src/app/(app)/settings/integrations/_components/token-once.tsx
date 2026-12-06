'use client';

import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';

import area from '../integrations.module.css';

/**
 * A secret shown once (an API client's token, a webhook's signing secret), whole so a hand copy matches, with a
 * Copy button. It keeps no state and writes the value nowhere else.
 */
export function TokenOnce({ label, value }: { label: string; value: string }) {
  const copy = () => {
    void navigator.clipboard.writeText(value).then(
      () => toast.success('Copied.'),
      () => toast.error('It could not be copied. Select it and copy it instead.'),
    );
  };
  return (
    <div className={area.tokenRow}>
      <code className={area.tokenValue} data-testid="token-once-value">
        {value}
      </code>
      <Button variant="secondary" size="small" onClick={copy}>
        {`Copy ${label}`}
      </Button>
    </div>
  );
}
