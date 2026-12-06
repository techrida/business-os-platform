import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { templateVersionOptions } from '@/components/people/labels/performance';
import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import { CycleForm } from '@/components/people/performance/cycle-form';
import { listPerformanceTemplates } from '@/lib/api-performance';
import { requireStaffSession } from '@/lib/bff';
import { hasGrant } from '@/lib/grants';
import { loadPeopleViewer } from '@/lib/people-viewer.server';

// Performance > Cycles > New cycle (P7 unit H24).

export const metadata: Metadata = { title: 'New cycle · Business OS' };

export default async function NewPerformanceCyclePage(): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/performance/cycles/new');
  const viewer = await loadPeopleViewer(session);
  if (!hasGrant(viewer.grants, 'performance.manage')) notFound();
  const templates = await listPerformanceTemplates(session);
  return (
    <PeopleHubLayout
      hub="performance"
      title="New cycle"
      activeHref="/performance/cycles"
      viewer={viewer}
    >
      <CycleForm versions={templateVersionOptions(templates)} />
    </PeopleHubLayout>
  );
}
