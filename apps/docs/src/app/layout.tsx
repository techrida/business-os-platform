import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Toaster } from 'sonner';

// Self-hosted Outfit Variable font must load before globals.css consumes "Outfit Variable".
import '@fontsource-variable/outfit';
import './globals.css';

export const metadata: Metadata = {
  title: {
    default: 'Business OS Docs',
    template: '%s — Business OS Docs',
  },
  description:
    'Step-by-step workflow guides, module overviews, role quickstarts, and portal documentation for Business OS.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="light">
      <body>
        {children}
        <Toaster
          position="top-right"
          toastOptions={{
            style: {
              background: 'var(--toast-bg)',
              border: '1px solid var(--toast-border)',
              color: 'var(--toast-text)',
              boxShadow: 'var(--shadow-section)',
              borderRadius: 'var(--radius-xl)',
              fontFamily: 'var(--font-family-primary)',
              fontSize: 'var(--font-size-body-small)',
            },
          }}
        />
      </body>
    </html>
  );
}
