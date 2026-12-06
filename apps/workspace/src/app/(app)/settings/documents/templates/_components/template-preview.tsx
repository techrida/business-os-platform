'use client';

import type { PreviewDocumentTemplateBody } from '@bos/contracts';
import type { ReactNode } from 'react';

export function TemplatePreview({
  trigger,
}: {
  body: PreviewDocumentTemplateBody;
  trigger: ReactNode;
}) {
  return <>{trigger}</>;
}
