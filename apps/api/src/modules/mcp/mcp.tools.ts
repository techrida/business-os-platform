// Tool catalogue and API discovery index for the Business OS MCP server. Pure data plus search
// helpers: execution lives in McpServerService so tests can drive the protocol without HTTP.
import { buildOpenApiDocument } from '@bos/contracts';

export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

export interface BosRouteIndexEntry {
  readonly method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  readonly path: string;
  readonly tag: string;
  readonly summary: string;
}

const noArgsSchema = {
  type: 'object',
  properties: {},
  additionalProperties: false,
} as const;

const nonNegativeInt = { type: 'integer', minimum: 1 } as const;

const confirmProperty = {
  type: 'boolean',
  description:
    'Must be true to perform a write. Without it the tool returns a preview and changes nothing.',
} as const;

/** Curated, task-shaped tools an assistant can call without knowing the REST routes. */
export const CURATED_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'bos_whoami',
    description: 'Who am I? Returns the signed-in user, organization and effective permissions.',
    inputSchema: noArgsSchema,
  },
  {
    name: 'bos_search',
    description:
      'Search across Business OS records the caller may see. Requires at least 2 characters.',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', minLength: 2, maxLength: 100 },
        types: { type: 'string', description: 'Optional comma-separated result type keys.' },
        limit: { type: 'integer', minimum: 1, maximum: 10 },
      },
      required: ['q'],
      additionalProperties: false,
    },
  },
  {
    name: 'bos_get_inbox',
    description: 'List the caller’s approval inbox items with optional text and type filters.',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string' },
        documentType: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        offset: { type: 'integer', minimum: 0 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'bos_list_projects',
    description:
      'List projects visible to the caller, optionally filtered by status, manager, customer or text.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string' },
        projectManagerUserId: { type: 'string' },
        customerPartyId: { type: 'string' },
        q: { type: 'string' },
        limit: nonNegativeInt,
        offset: { type: 'integer', minimum: 0 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'bos_get_project',
    description: 'Read one project by id.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Project UUID.' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'bos_list_work_items',
    description:
      'List work items of a project, optionally with a filter expression or archived items.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project UUID.' },
        filters: { type: 'string' },
        includeArchived: { type: 'boolean' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'bos_create_work_item',
    description:
      'Create a PM work item in a project. Requires confirm: true; without it returns a preview only.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project UUID.' },
        name: { type: 'string', minLength: 1, maxLength: 500 },
        descriptionHtml: { type: 'string' },
        stateId: { type: 'string' },
        priority: { type: 'string' },
        startDate: { type: ['string', 'null'] },
        targetDate: { type: ['string', 'null'] },
        parentId: { type: ['string', 'null'] },
        milestoneId: { type: ['string', 'null'] },
        cycleId: { type: ['string', 'null'] },
        estimateHours: { type: ['string', 'null'] },
        assigneeUserIds: { type: 'array', items: { type: 'string' } },
        labelIds: { type: 'array', items: { type: 'string' } },
        confirm: confirmProperty,
      },
      required: ['projectId', 'name'],
      additionalProperties: true,
    },
  },
  {
    name: 'bos_update_work_item',
    description:
      'Update a PM work item. Requires expectedVersion and confirm: true; without confirm returns a preview only.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project UUID.' },
        id: { type: 'string', description: 'Work item UUID.' },
        expectedVersion: { type: 'integer', minimum: 1 },
        name: { type: 'string' },
        descriptionHtml: { type: 'string' },
        stateId: { type: 'string' },
        priority: { type: 'string' },
        startDate: { type: ['string', 'null'] },
        targetDate: { type: ['string', 'null'] },
        estimateHours: { type: ['string', 'null'] },
        confirm: confirmProperty,
      },
      required: ['projectId', 'id', 'expectedVersion'],
      additionalProperties: true,
    },
  },
  {
    name: 'bos_list_leads',
    description:
      'List sales leads visible to the caller with optional stage, source, owner, customer and text filters.',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string' },
        stage: { type: 'string' },
        source: { type: 'string' },
        ownerUserId: { type: 'string' },
        customerId: {
          type: 'string',
          description: 'Customer UUID; lists only leads linked to that customer.',
        },
        limit: nonNegativeInt,
        offset: { type: 'integer', minimum: 0 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'bos_list_customers',
    description: 'List customers with optional relationship, industry and text filters.',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string' },
        relationship: { type: 'string' },
        industry: { type: 'string' },
        limit: nonNegativeInt,
        offset: { type: 'integer', minimum: 0 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'bos_list_invoices',
    description: 'List invoices with optional kind, status, settlement, customer and date filters.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string' },
        status: { type: 'string' },
        settlement: { type: 'string' },
        customerId: { type: 'string' },
        q: { type: 'string' },
        issuedFrom: { type: 'string' },
        issuedTo: { type: 'string' },
        limit: nonNegativeInt,
        offset: { type: 'integer', minimum: 0 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'bos_list_approvals',
    description: 'List pending approvals addressed to the caller (the approval inbox).',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string' },
        documentType: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        offset: { type: 'integer', minimum: 0 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'bos_list_quote_requests',
    description:
      'List incoming customer quote requests visible to the caller in the acting entity.',
    inputSchema: noArgsSchema,
  },
  {
    name: 'bos_list_invite_requests',
    description:
      'List staff invitation approval requests visible to the caller, optionally filtered by employee, status or limit.',
    inputSchema: {
      type: 'object',
      properties: {
        employeeId: { type: 'string', description: 'Employee UUID.' },
        status: {
          type: 'string',
          enum: ['pending_approval', 'approved_sending', 'sent', 'rejected', 'cancelled'],
        },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'bos_api_discover',
    description:
      'Discover Business OS API routes and tools by keyword, tag or HTTP method. Searches the published OpenAPI document and a concise built-in route index.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Keyword to match against path, summary, tag or tool name.',
        },
        tag: {
          type: 'string',
          description:
            'Optional area tag such as projects, pm, leads, opportunities, customers, invoices, quotations, portal, admin, approvals.',
        },
        method: { type: 'string', enum: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'] },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'bos_api_request',
    description:
      'Call any Business OS /v1 API endpoint as the signed-in user. Non-GET requests need confirm: true. Path must start with /v1/ and must not contain .., // or point at /v1/mcp.',
    inputSchema: {
      type: 'object',
      properties: {
        method: {
          type: 'string',
          enum: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
          description: 'HTTP method; defaults to GET.',
        },
        path: { type: 'string', description: 'API path starting with /v1/ (without the host).' },
        query: {
          type: 'object',
          description:
            'Query string parameters; arrays are repeated, null/undefined entries are skipped.',
          additionalProperties: true,
        },
        body: { description: 'JSON request body for POST, PATCH or PUT.' },
        idempotencyKey: {
          type: 'string',
          description: 'Idempotency-Key for a write. POST gets a generated UUID when omitted.',
        },
        confirm: confirmProperty,
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
];

/** Concise built-in index of the common Business OS routes (not only the published partner API). */
export const BOS_ROUTE_INDEX: readonly BosRouteIndexEntry[] = [
  {
    method: 'GET',
    path: '/v1/me',
    tag: 'me',
    summary: 'Current user, organization and permissions.',
  },
  {
    method: 'GET',
    path: '/v1/me/work-summary',
    tag: 'me',
    summary: 'Work summary for the caller.',
  },
  {
    method: 'GET',
    path: '/v1/search',
    tag: 'search',
    summary: 'Search records visible to the caller.',
  },
  {
    method: 'GET',
    path: '/v1/approvals/inbox',
    tag: 'approvals',
    summary: 'Caller’s approval inbox.',
  },
  {
    method: 'GET',
    path: '/v1/approvals/inbox/summary',
    tag: 'approvals',
    summary: 'Approval inbox counts by type.',
  },
  {
    method: 'GET',
    path: '/v1/approvals/inbox/count',
    tag: 'approvals',
    summary: 'Approval inbox count.',
  },
  {
    method: 'GET',
    path: '/v1/approvals/requests/:id',
    tag: 'approvals',
    summary: 'Read one approval request.',
  },
  {
    method: 'POST',
    path: '/v1/approvals/requests/:id/actions',
    tag: 'approvals',
    summary: 'Decide an approval step.',
  },
  {
    method: 'POST',
    path: '/v1/approvals/requests/:id/reroute',
    tag: 'approvals',
    summary: 'Reroute an approval request.',
  },
  {
    method: 'POST',
    path: '/v1/approvals/preview',
    tag: 'approvals',
    summary: 'Preview the approval route for a document.',
  },
  { method: 'GET', path: '/v1/projects', tag: 'projects', summary: 'List projects.' },
  { method: 'POST', path: '/v1/projects', tag: 'projects', summary: 'Create a manual project.' },
  { method: 'GET', path: '/v1/projects/:id', tag: 'projects', summary: 'Read one project.' },
  {
    method: 'PATCH',
    path: '/v1/projects/:id/plan',
    tag: 'projects',
    summary: 'Update a project plan.',
  },
  {
    method: 'POST',
    path: '/v1/projects/:id/activate',
    tag: 'projects',
    summary: 'Activate a project.',
  },
  {
    method: 'POST',
    path: '/v1/projects/:id/hold',
    tag: 'projects',
    summary: 'Put a project on hold.',
  },
  {
    method: 'POST',
    path: '/v1/projects/:id/resume',
    tag: 'projects',
    summary: 'Resume a held project.',
  },
  {
    method: 'POST',
    path: '/v1/projects/:id/complete',
    tag: 'projects',
    summary: 'Complete a project.',
  },
  {
    method: 'GET',
    path: '/v1/pm/projects/:projectId/work-items',
    tag: 'pm',
    summary: 'List a project’s work items.',
  },
  {
    method: 'GET',
    path: '/v1/pm/projects/:projectId/work-items/:id',
    tag: 'pm',
    summary: 'Read one work item.',
  },
  {
    method: 'POST',
    path: '/v1/pm/projects/:projectId/work-items',
    tag: 'pm',
    summary: 'Create a work item.',
  },
  {
    method: 'PATCH',
    path: '/v1/pm/projects/:projectId/work-items/:id',
    tag: 'pm',
    summary: 'Update a work item.',
  },
  {
    method: 'POST',
    path: '/v1/pm/projects/:projectId/work-items/:id/assign',
    tag: 'pm',
    summary: 'Assign a work item.',
  },
  {
    method: 'POST',
    path: '/v1/pm/projects/:projectId/work-items/:id/archive',
    tag: 'pm',
    summary: 'Archive a work item.',
  },
  {
    method: 'GET',
    path: '/v1/pm/projects/:projectId/states',
    tag: 'pm',
    summary: 'List work item states.',
  },
  {
    method: 'GET',
    path: '/v1/pm/projects/:projectId/labels',
    tag: 'pm',
    summary: 'List work item labels.',
  },
  {
    method: 'GET',
    path: '/v1/pm/projects/:projectId/cycles',
    tag: 'pm',
    summary: 'List project cycles.',
  },
  {
    method: 'GET',
    path: '/v1/pm/projects/:projectId/milestones',
    tag: 'pm',
    summary: 'List project milestones.',
  },
  { method: 'GET', path: '/v1/leads', tag: 'leads', summary: 'List sales leads.' },
  { method: 'POST', path: '/v1/leads', tag: 'leads', summary: 'Create a sales lead.' },
  { method: 'GET', path: '/v1/leads/summary', tag: 'leads', summary: 'Lead pipeline summary.' },
  { method: 'GET', path: '/v1/leads/:id', tag: 'leads', summary: 'Read one lead.' },
  { method: 'PATCH', path: '/v1/leads/:id', tag: 'leads', summary: 'Update a lead.' },
  { method: 'PATCH', path: '/v1/leads/:id/stage', tag: 'leads', summary: 'Advance a lead stage.' },
  {
    method: 'GET',
    path: '/v1/opportunities',
    tag: 'opportunities',
    summary: 'List opportunities.',
  },
  {
    method: 'GET',
    path: '/v1/opportunities/:id',
    tag: 'opportunities',
    summary: 'Read one opportunity.',
  },
  {
    method: 'PATCH',
    path: '/v1/opportunities/:id/stage',
    tag: 'opportunities',
    summary: 'Advance an opportunity stage.',
  },
  {
    method: 'PATCH',
    path: '/v1/opportunities/:id/owner',
    tag: 'opportunities',
    summary: 'Reassign an opportunity.',
  },
  {
    method: 'GET',
    path: '/v1/opportunities/owner-filter',
    tag: 'opportunities',
    summary: 'List opportunity owners for the list filter.',
  },
  { method: 'GET', path: '/v1/customers', tag: 'customers', summary: 'List customers.' },
  { method: 'POST', path: '/v1/customers', tag: 'customers', summary: 'Create a customer.' },
  {
    method: 'GET',
    path: '/v1/customers/industries',
    tag: 'customers',
    summary: 'List customer industries.',
  },
  {
    method: 'GET',
    path: '/v1/customers/owners',
    tag: 'customers',
    summary: 'List customer owners.',
  },
  { method: 'GET', path: '/v1/customers/:id', tag: 'customers', summary: 'Read one customer.' },
  { method: 'PATCH', path: '/v1/customers/:id', tag: 'customers', summary: 'Update a customer.' },
  { method: 'GET', path: '/v1/invoices', tag: 'invoices', summary: 'List invoices.' },
  { method: 'POST', path: '/v1/invoices', tag: 'invoices', summary: 'Create an invoice draft.' },
  {
    method: 'GET',
    path: '/v1/invoices/summary',
    tag: 'invoices',
    summary: 'Invoice counts by status.',
  },
  { method: 'GET', path: '/v1/invoices/:id', tag: 'invoices', summary: 'Read one invoice.' },
  {
    method: 'POST',
    path: '/v1/invoices/:id/submit',
    tag: 'invoices',
    summary: 'Submit an invoice for approval.',
  },
  { method: 'POST', path: '/v1/invoices/:id/issue', tag: 'invoices', summary: 'Issue an invoice.' },
  {
    method: 'PATCH',
    path: '/v1/invoices/:id/due-date',
    tag: 'invoices',
    summary: 'Change an invoice due date.',
  },
  {
    method: 'GET',
    path: '/v1/quote-requests',
    tag: 'quotations',
    summary: 'List incoming customer quote requests.',
  },
  {
    method: 'GET',
    path: '/v1/quote-requests/:id',
    tag: 'quotations',
    summary: 'Read one customer quote request.',
  },
  {
    method: 'POST',
    path: '/v1/quote-requests/:id/dismiss',
    tag: 'quotations',
    summary: 'Dismiss a customer quote request.',
  },
  {
    method: 'POST',
    path: '/v1/quote-requests/:id/mark-converted',
    tag: 'quotations',
    summary: 'Mark a quote request converted to a quotation.',
  },
  {
    method: 'GET',
    path: '/v1/portal/quote-requests/catalog',
    tag: 'portal',
    summary: 'List catalogue items visible to the customer portal caller.',
  },
  {
    method: 'GET',
    path: '/v1/portal/quote-requests',
    tag: 'portal',
    summary: 'List the customer portal caller’s quote requests.',
  },
  {
    method: 'POST',
    path: '/v1/portal/quote-requests',
    tag: 'portal',
    summary: 'Submit a customer portal quote request.',
  },
  {
    method: 'GET',
    path: '/v1/portal/quote-requests/:id',
    tag: 'portal',
    summary: 'Read one of the customer portal caller’s quote requests.',
  },
  {
    method: 'PATCH',
    path: '/v1/portal/quote-requests/:id',
    tag: 'portal',
    summary: 'Edit an open customer portal quote request.',
  },
  {
    method: 'GET',
    path: '/v1/settings/client-catalog',
    tag: 'settings',
    summary: 'Read the portal catalogue item visibility list.',
  },
  {
    method: 'PUT',
    path: '/v1/settings/client-catalog',
    tag: 'settings',
    summary: 'Replace the portal catalogue item visibility list.',
  },
  {
    method: 'GET',
    path: '/v1/portal/kyb',
    tag: 'portal',
    summary: 'Read the customer portal KYB checklist and documents.',
  },
  {
    method: 'POST',
    path: '/v1/portal/kyb/documents',
    tag: 'portal',
    summary: 'Upload a customer portal KYB document.',
  },
  {
    method: 'GET',
    path: '/v1/portal/kyb/documents/:documentId/file',
    tag: 'portal',
    summary: 'Download a customer portal KYB document file.',
  },
  {
    method: 'GET',
    path: '/v1/portal/kyb-status',
    tag: 'portal',
    summary: 'Check whether the customer portal caller’s KYB case is approved.',
  },
  {
    method: 'GET',
    path: '/v1/employees/next-number',
    tag: 'people',
    summary: 'Preview the next employee number from the numbering pattern.',
  },
  {
    method: 'GET',
    path: '/v1/admin/users/invite-requests',
    tag: 'admin',
    summary: 'List staff invitation approval requests.',
  },
  {
    method: 'POST',
    path: '/v1/admin/users/invite-requests',
    tag: 'admin',
    summary: 'Submit a staff invitation through the approval flow.',
  },
  {
    method: 'POST',
    path: '/v1/admin/users/invite-requests/:id/approve',
    tag: 'admin',
    summary: 'Approve a pending staff invitation request.',
  },
  {
    method: 'POST',
    path: '/v1/admin/users/invite-requests/:id/reject',
    tag: 'admin',
    summary: 'Reject a pending staff invitation request.',
  },
  {
    method: 'POST',
    path: '/v1/admin/users/invite-requests/:id/cancel',
    tag: 'admin',
    summary: 'Cancel a pending staff invitation request.',
  },
  {
    method: 'POST',
    path: '/v1/admin/users/:id/resend-invite',
    tag: 'admin',
    summary: 'Resend an invitation email to an invited staff user.',
  },
];

export interface DiscoverRoute {
  readonly method: string;
  readonly path: string;
  readonly tag: string;
  readonly summary: string;
  readonly source: 'published-openapi' | 'built-in-index';
  readonly description?: string;
  readonly permission?: string;
}

export interface DiscoverResult {
  readonly routes: readonly DiscoverRoute[];
  readonly tools: readonly { readonly name: string; readonly description: string }[];
  readonly totalRoutes: number;
}

const normalize = (value: string): string => value.toLowerCase();

/** The published OpenAPI routes (currently the partner lead route) mapped into the same shape. */
function publishedRoutes(): DiscoverRoute[] {
  const document = buildOpenApiDocument();
  const routes: DiscoverRoute[] = [];
  for (const [path, methods] of Object.entries(document.paths)) {
    for (const [method, operation] of Object.entries(methods)) {
      if (operation === undefined) continue;
      routes.push({
        method: method.toUpperCase(),
        path,
        tag: 'public',
        summary: operation.summary,
        source: 'published-openapi',
        description: operation.description ?? '',
        permission: operation['x-permission'],
      });
    }
  }
  return routes;
}

/**
 * Search the published OpenAPI document plus the built-in route index and curated tools.
 * Matching is a simple case-insensitive substring test over method, path, tag, summary and
 * description; all routes are returned when no filter is given.
 */
export function discoverApi(input: {
  query?: unknown;
  tag?: unknown;
  method?: unknown;
  limit?: unknown;
}): DiscoverResult {
  const query = typeof input.query === 'string' ? normalize(input.query.trim()) : '';
  const tag = typeof input.tag === 'string' ? normalize(input.tag.trim()) : '';
  const method = typeof input.method === 'string' ? input.method.trim().toUpperCase() : '';
  const rawLimit = typeof input.limit === 'number' ? input.limit : 50;
  const limit = Math.min(100, Math.max(1, Math.floor(Number.isFinite(rawLimit) ? rawLimit : 50)));

  const all: DiscoverRoute[] = [
    ...publishedRoutes(),
    ...BOS_ROUTE_INDEX.map((entry) => ({
      method: entry.method,
      path: entry.path,
      tag: entry.tag,
      summary: entry.summary,
      source: 'built-in-index' as const,
    })),
  ];
  const filtered = all.filter((route) => {
    if (method !== '' && route.method !== method) return false;
    if (tag !== '' && normalize(route.tag) !== tag) return false;
    if (query === '') return true;
    const haystack = normalize(
      `${route.method} ${route.path} ${route.tag} ${route.summary} ${route.description ?? ''}`,
    );
    return haystack.includes(query);
  });

  const tools = CURATED_TOOLS.filter((tool) => {
    if (tag !== '' && tag !== 'tools' && tag !== 'mcp') return false;
    if (query === '') return true;
    return normalize(`${tool.name} ${tool.description}`).includes(query);
  }).map((tool) => ({ name: tool.name, description: tool.description }));

  return {
    routes: filtered.slice(0, limit),
    tools: tools.slice(0, limit),
    totalRoutes: filtered.length,
  };
}
