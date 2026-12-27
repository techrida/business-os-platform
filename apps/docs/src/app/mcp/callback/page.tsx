import type { Metadata } from 'next';
import { Suspense } from 'react';
import { McpCallbackClient } from '@/components/mcp/McpCallbackClient';
import { McpShell } from '@/components/mcp/McpShell';
import { StateCard } from '@/components/mcp/StateCard';
import styles from '@/components/mcp/mcp.module.css';

export const metadata: Metadata = {
  title: 'Completing Business OS sign-in',
  description: 'Finish connecting your AI client to Business OS.',
};

export default function McpCallbackPage() {
  return (
    <McpShell centered>
      <Suspense
        fallback={
          <StateCard
            tone="brand"
            icon={<span className={styles.spinner} />}
            title="Completing sign-in..."
            description="Checking your Business OS authorization response."
          />
        }
      >
        <McpCallbackClient />
      </Suspense>
    </McpShell>
  );
}
