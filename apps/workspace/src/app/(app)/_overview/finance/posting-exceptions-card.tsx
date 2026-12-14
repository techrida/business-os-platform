import Link from 'next/link';
import type { ReactNode } from 'react';

import { StatCard } from '@/components/ui/stat-card';
import { getGlBooks } from '@/lib/api-gl-books';
import type { OverviewCardProps } from '../types';

export async function PostingExceptionsCard(props: OverviewCardProps): Promise<ReactNode> {
  let openExceptions: number | undefined;
  try {
    const books = await getGlBooks(props.session);
    openExceptions = books.openExceptions;
  } catch {
    openExceptions = undefined;
  }
  const failed = openExceptions === undefined;
  const value: number | string = openExceptions ?? '–';
  const warning = openExceptions !== undefined && openExceptions > 0;
  return (
    <StatCard
      label="Posting exceptions"
      value={value}
      icon="layers"
      tone={warning ? 'warning' : 'neutral'}
      detail={
        failed ? (
          'Could not load the books.'
        ) : openExceptions ? (
          <Link href="/accounting/exceptions">Posting exceptions</Link>
        ) : (
          'Every document is in the books.'
        )
      }
    />
  );
}
