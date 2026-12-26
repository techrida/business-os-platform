import type { Metadata } from 'next';
import { Suspense } from 'react';
import { McpErrorStateClient } from '@/components/mcp/McpErrorStateClient';
import { McpShell } from '@/components/mcp/McpShell';
import { StateCard } from '@/components/mcp/StateCard';
import styles from '@/components/mcp/mcp.module.css';

export const metadata: Metadata = {
  title: 'Business OS MCP connection error',
  description: 'Troubleshoot a Business OS MCP connection error.',
};

export default function McpErrorPage() {
  return (
    <McpShell centered>
      <Suspense
        fallback={
          <StateCard
            tone="brand"
            icon={<span className={styles.spinner} />}
            title="Loading connection details..."
            description="Checking what went wrong with your Business OS MCP connection."
          />
        }
      >
        <McpErrorStateClient />
      </Suspense>
    </McpShell>
  );
}
