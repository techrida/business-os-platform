// Projects in the global search (unit C06): code and name, with the project list's read reach.
import { projects } from '@bos/db';
import { and, eq, sql, type SQL } from 'drizzle-orm';

import { searchFragment, type SearchProvider } from '../search/search-provider';
import { projectReadWhere } from './projects-lifecycle.service';

export const PROJECT_SEARCH: SearchProvider = {
  type: 'project',
  label: 'Projects',
  permission: 'project.read',
  listPath: '/projects',
  link: (id) => `/projects/${id}`,
  fragment: (q, principal) =>
    searchFragment({
      type: 'project',
      q,
      from: sql`${projects}`,
      id: sql`${projects.id}`,
      title: sql`${projects.name}`,
      subtitle: sql`${projects.code}`,
      status: sql`${projects.status}`,
      columns: [projects.code, projects.name],
      reach: and(
        eq(projects.tenantId, principal.tenantId),
        eq(projects.organizationId, principal.organizationId),
        projectReadWhere(principal, {
          tenantId: principal.tenantId,
          organizationId: principal.organizationId,
        }),
      ) as SQL,
    }),
};
