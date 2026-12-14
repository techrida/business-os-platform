import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Alert } from '@/components/ui/alert';
import { Panel } from '@/components/ui/panel';
import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import { hasGrant } from '@/lib/grants';
import { getPeopleStructure } from '@/lib/api-employees';
import { requireStaffSession } from '@/lib/bff';
import { loadPeopleViewer } from '@/lib/people-viewer.server';
import { StructureTree } from '../_components/structure-tree';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Employees · Business OS' };
export default async function StructurePage() {
  const session = await requireStaffSession('/people/structure');
  const viewer = await loadPeopleViewer(session);
  if (!hasGrant(viewer.grants, 'employee.directory.read')) notFound();
  let structure;
  try {
    structure = await getPeopleStructure(session);
  } catch {
    structure = null;
  }
  if (!structure)
    return (
      <PeopleHubLayout
        hub="employees"
        title="Employees"
        activeHref="/people/structure"
        viewer={viewer}
      >
        <Alert tone="error" title="The structure did not load">
          Try again later.
        </Alert>
      </PeopleHubLayout>
    );
  return (
    <PeopleHubLayout
      hub="employees"
      title="Employees"
      activeHref="/people/structure"
      viewer={viewer}
    >
      <Panel title="Reporting lines">
        <StructureTree nodes={structure.nodes} />
      </Panel>
    </PeopleHubLayout>
  );
}
