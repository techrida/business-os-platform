import Link from 'next/link';
import type { DocType, RelatedLink } from '@/lib/docs-schema';
import styles from './docs-components.module.css';

export interface RelatedTasksProps {
  links: RelatedLink[];
}

const TYPE_LABEL: Record<DocType, string> = {
  overview: 'Overview',
  'how-to': 'How-to',
  quickstart: 'Quickstart',
  portal: 'Portal Guide',
  reference: 'Reference',
};

export function RelatedTasks({ links }: RelatedTasksProps) {
  if (links.length === 0) return null;

  return (
    <div className={styles.relatedGrid}>
      {links.map((link, idx) => {
        const href = link.slug.startsWith('/docs')
          ? link.slug
          : `/docs/${link.slug.replace(/^\/+/, '')}`;
        return (
          <Link key={`${idx}-${link.slug}`} href={href} className={styles.relatedCard}>
            <div className={styles.relatedMeta}>
              <span className={styles.relatedTypeBadge}>{TYPE_LABEL[link.type]}</span>
              {link.estimatedMinutes ? (
                <span className={styles.relatedDuration}>~{link.estimatedMinutes} min</span>
              ) : null}
            </div>
            <div className={styles.relatedTitle}>{link.title}</div>
            {link.description ? <div className={styles.relatedDesc}>{link.description}</div> : null}
          </Link>
        );
      })}
    </div>
  );
}
