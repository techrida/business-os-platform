import type { Metadata } from 'next';
import { z } from 'zod';

import { Field, Select } from '@/components/ui/field';
import { getProfitAndLoss } from '@/lib/api-gl-reports';
import { listProjects } from '@/lib/api-projects';

import { PeriodStatementPage } from '../_components/period-statement-page';
import { firstParam } from '../_lib/statement-links';

export const metadata: Metadata = { title: 'Profit and loss · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/accounting/reports/profit-and-loss';
const GUID = z.guid();

export default function ProfitAndLossPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return PeriodStatementPage({
    title: 'Profit and loss',
    path: PATH,
    searchParams,
    fetchStatement: (session, query) => getProfitAndLoss(session, query),
    loadExtra: async (session, params) => {
      const rawProjectId = firstParam(params.projectId);
      const projectId =
        rawProjectId && GUID.safeParse(rawProjectId).success ? rawProjectId : undefined;
      const projectPage = await listProjects(session, { limit: 100 }).catch(() => ({
        items: [],
        total: 0,
      }));
      return {
        ...(projectId ? { queryExtra: { projectId }, exportExtra: { projectId } } : {}),
        filterNode: (
          <Field label="Project">
            {(control) => (
              <Select
                {...control}
                name="projectId"
                value={projectId ?? ''}
                options={[
                  { value: '', label: 'All projects' },
                  ...projectPage.items.map((project) => ({
                    value: project.id,
                    label: `${project.code} ${project.name}`,
                  })),
                ]}
              />
            )}
          </Field>
        ),
      };
    },
  });
}
