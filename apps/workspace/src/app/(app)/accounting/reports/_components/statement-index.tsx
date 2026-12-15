import Link from 'next/link';

import { Panel } from '@/components/ui/panel';

import type { StatementLink } from '../_lib/statement-links';

export function StatementIndex({ links }: { links: readonly StatementLink[] }) {
  return (
    <div
      style={{
        display: 'grid',
        gap: 16,
        gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 280px), 1fr))',
      }}
    >
      {links.map((link) => (
        <Panel key={link.href} title={<Link href={link.href}>{link.title}</Link>}>
          <p>{link.definition}</p>
        </Panel>
      ))}
    </div>
  );
}
