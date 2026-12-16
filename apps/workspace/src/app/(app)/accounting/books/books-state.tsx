import type { ReactNode } from 'react';
import { GL_ACCOUNT_ROLES, type GlBooksDto } from '@bos/contracts';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { FactList, Panel } from '@/components/ui/panel';

import { BooksSettingsDialog } from './settings-dialog';

const STATE_WORDS: Record<
  GlBooksDto['state'],
  { word: string; tone: 'neutral' | 'warning' | 'success' }
> = {
  setup: { word: 'Setup', tone: 'neutral' },
  trial: { word: 'Trial', tone: 'warning' },
  live: { word: 'Live', tone: 'success' },
};

export function BooksState({
  books,
  canManage,
  keySeed,
}: {
  books: GlBooksDto;
  canManage: boolean;
  keySeed: string;
}): ReactNode {
  const state = STATE_WORDS[books.state];
  const missingLabels = GL_ACCOUNT_ROLES.filter((role) => books.missingRoles.includes(role.key))
    .map((role) => role.label)
    .join(', ');
  return (
    <Panel title="Books" actions={<Badge tone={state.tone}>{state.word}</Badge>}>
      <FactList
        facts={[
          { key: 'generation', label: 'Generation', value: books.currentGeneration },
          { key: 'start', label: 'Books start date', value: books.booksStartDate ?? 'Not set' },
          {
            key: 'rounding',
            label: 'Rounding tolerance',
            value: `NPR ${books.roundingToleranceNpr}`,
          },
          { key: 'unposted', label: 'Documents not yet in the books', value: books.unpostedEvents },
          { key: 'examples', label: 'Examples still to sign off', value: books.exampleRows },
        ]}
      />
      {books.runningRunId ? (
        <Alert tone="info">A rebuild is running. This page shows the last finished run.</Alert>
      ) : null}
      {books.state === 'setup' && books.missingRoles.length > 0 ? (
        <Alert tone="warning">
          Set an account for these roles before you start the trial: {missingLabels}.
        </Alert>
      ) : null}
      {canManage ? <BooksSettingsDialog books={books} keySeed={keySeed} /> : null}
    </Panel>
  );
}
