'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { AlertIcon } from './icons';
import { getMcpErrorCopy, readErrorParams } from './mcp-state';
import { StateCard } from './StateCard';
import styles from './mcp.module.css';

export function McpErrorStateClient() {
  const searchParams = useSearchParams();
  const copy = getMcpErrorCopy(readErrorParams(searchParams));

  return (
    <StateCard tone="error" icon={<AlertIcon />} title={copy.title} description={copy.description}>
      {copy.reference ? (
        <p className={styles.stateReference}>
          Reference: <code>{copy.reference}</code>
        </p>
      ) : null}
      <div className={styles.stateActions}>
        <Link href="/mcp" className={styles.primaryButton}>
          Try again
        </Link>
        <a href="/mcp/llms.txt" className={styles.secondaryButton} target="_blank" rel="noreferrer">
          View setup instructions
        </a>
      </div>
    </StateCard>
  );
}
