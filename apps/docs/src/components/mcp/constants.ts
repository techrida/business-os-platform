export const DEFAULT_DOCS_ORIGIN = 'https://bos.techrida.com';

export const MCP_SERVER_NAME = 'business-os';

export const DEFAULT_MCP_ENDPOINT = `${DEFAULT_DOCS_ORIGIN}/api/mcp`;

export const DEFAULT_MCP_LLMS_TXT_URL = `${DEFAULT_DOCS_ORIGIN}/mcp/llms.txt`;

export const QUICK_SETUP_PROMPT =
  'Read https://bos.techrida.com/mcp/llms.txt and connect me to the Business OS MCP server at https://bos.techrida.com/api/mcp using OAuth 2.1, then verify my connection with bos_whoami.';

export const VERIFY_CONNECTION_PROMPT = 'Run bos_whoami to verify my Business OS connection.';

export interface McpToolDoc {
  name: string;
  description: string;
  requiresConfirm?: boolean;
}

export const CURATED_MCP_TOOLS: readonly McpToolDoc[] = [
  {
    name: 'bos_whoami',
    description:
      'Return the signed-in Business OS user, organization, and effective role and permissions.',
  },
  {
    name: 'bos_search',
    description: 'Search across Business OS records and modules with a query string.',
  },
  {
    name: 'bos_get_inbox',
    description: 'List pending approvals and work items in your Business OS inbox.',
  },
  {
    name: 'bos_list_projects',
    description: 'List projects visible to your Business OS role.',
  },
  {
    name: 'bos_get_project',
    description: 'Get details for a single project by ID.',
  },
  {
    name: 'bos_list_work_items',
    description: 'List work items for a project.',
  },
  {
    name: 'bos_create_work_item',
    description: 'Create a work item in a project.',
    requiresConfirm: true,
  },
  {
    name: 'bos_update_work_item',
    description: 'Update an existing work item, including status, assignee, or fields.',
    requiresConfirm: true,
  },
  {
    name: 'bos_list_leads',
    description: 'List CRM leads visible to your Business OS role.',
  },
  {
    name: 'bos_list_customers',
    description: 'List customers visible to your Business OS role.',
  },
  {
    name: 'bos_list_invoices',
    description: 'List invoices visible to your Business OS role.',
  },
  {
    name: 'bos_list_approvals',
    description: 'List approval requests visible to your Business OS role.',
  },
  {
    name: 'bos_list_quote_requests',
    description: 'List incoming customer quote requests visible to your Business OS role.',
  },
  {
    name: 'bos_list_invite_requests',
    description: 'List staff invitation approval requests visible to your Business OS role.',
  },
];

export const UNIVERSAL_MCP_TOOLS: readonly McpToolDoc[] = [
  {
    name: 'bos_api_discover',
    description:
      'Search the Business OS OpenAPI document and route index by keyword, tag, or HTTP method to discover endpoints and schemas.',
  },
  {
    name: 'bos_api_request',
    description:
      'Call any /v1/* Business OS API endpoint with GET, POST, PATCH, PUT, or DELETE. Non-GET requests require confirm: true.',
    requiresConfirm: true,
  },
];
