import {
  CURATED_MCP_TOOLS,
  DEFAULT_DOCS_ORIGIN,
  MCP_SERVER_NAME,
  UNIVERSAL_MCP_TOOLS,
} from './constants';

const HOST_PATTERN =
  /^(?:localhost|\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*)(?::\d{1,5})?$/i;

function normalizeConfiguredOrigin(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

function hostnameOf(host: string): string {
  if (host.startsWith('[')) return host.slice(0, host.indexOf(']') + 1).toLowerCase();
  const colon = host.lastIndexOf(':');
  return (colon === -1 ? host : host.slice(0, colon)).toLowerCase();
}

function resolveProtocol(request: Request, host: string): string {
  const forwarded = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  if (forwarded === 'http' || forwarded === 'https') return forwarded;

  try {
    const requestUrl = new URL(request.url);
    if (requestUrl.hostname.toLowerCase() === hostnameOf(host)) {
      return requestUrl.protocol === 'http:' ? 'http' : 'https';
    }
  } catch {
    // Fall through to the public HTTPS default.
  }
  return 'https';
}

export function resolveDocsOrigin(
  request: Request,
  publicUrl: string | undefined = process.env.DOCS_PUBLIC_URL,
): string {
  const configured = normalizeConfiguredOrigin(publicUrl);
  if (configured) return configured;

  const host = request.headers.get('host')?.trim();
  if (host && HOST_PATTERN.test(host)) {
    return `${resolveProtocol(request, host)}://${host.toLowerCase()}`;
  }

  return DEFAULT_DOCS_ORIGIN;
}

function formatToolList(tools: typeof CURATED_MCP_TOOLS): string {
  return tools
    .map((tool) => {
      const suffix = tool.requiresConfirm ? ' [WRITE - requires confirm: true]' : '';
      return `- ${tool.name}: ${tool.description}${suffix}`;
    })
    .join('\n');
}

export function buildMcpLlmsTxt(origin: string): string {
  const endpoint = `${origin}/api/mcp`;
  const protectedResource = `${origin}/.well-known/oauth-protected-resource`;
  const authorizationServer = `${origin}/.well-known/oauth-authorization-server`;
  const registerEndpoint = `${origin}/api/mcp/oauth/register`;
  const authorizeEndpoint = `${origin}/api/mcp/oauth/authorize`;
  const tokenEndpoint = `${origin}/api/mcp/oauth/token`;
  const callbackUrl = `${origin}/mcp/callback`;

  return `# Business OS MCP Server

Server name: ${MCP_SERVER_NAME}
Transport: Streamable HTTP (MCP protocol 2025-03-26)
MCP endpoint: ${endpoint}
Authentication: OAuth 2.1 with PKCE (S256) and Dynamic Client Registration (RFC 7591)

## Quick setup prompt

Copy and paste this prompt into Claude, ChatGPT, Cursor, Codex, Antigravity, or any AI assistant with MCP support:

Read ${origin}/mcp/llms.txt and connect me to the Business OS MCP server at ${endpoint} using OAuth 2.1, then verify my connection with bos_whoami.

## OAuth 2.1 discovery

- Protected Resource Metadata (RFC 9728): ${protectedResource}
- Authorization Server Metadata (RFC 8414): ${authorizationServer}
- Dynamic Client Registration: POST ${registerEndpoint}
- Authorization endpoint: ${authorizeEndpoint}
- Token endpoint: ${tokenEndpoint}
- Browser redirect URI: ${callbackUrl}
- Scopes: openid profile email offline_access
- Bearer token header: Authorization: Bearer <access_token>

To connect: point your MCP client at ${endpoint}. If the server returns 401, read the resource_metadata URL from the WWW-Authenticate header, register a client with DCR, complete the OAuth 2.1 authorization code + PKCE (S256) flow in the browser, approve the connection on Business OS's consent page, then send Authorization: Bearer <access_token> on every MCP request.

## Client setup

### Claude Code

claude mcp add --transport http ${MCP_SERVER_NAME} ${endpoint}

### Cursor (.cursor/mcp.json)

{
  "mcpServers": {
    "${MCP_SERVER_NAME}": {
      "url": "${endpoint}"
    }
  }
}

### Codex / Antigravity / generic Streamable HTTP client

URL: ${endpoint}
Transport: Streamable HTTP
Auth: OAuth 2.1 auto-discovery (${protectedResource})

### ChatGPT / any remote MCP client

Use the remote MCP server URL ${endpoint} with Streamable HTTP and OAuth 2.1 authentication.

## Tools

### Curated tools (${CURATED_MCP_TOOLS.length})

${formatToolList(CURATED_MCP_TOOLS)}

### Universal OpenAPI tools (2)

${formatToolList(UNIVERSAL_MCP_TOOLS)}

## Verification

1. Connect your client, complete Business OS sign-in in the browser, and approve the connection on the Business OS consent page.
2. Call bos_whoami.
3. Confirm the returned user, organization, and role match your Business OS account.

Example verification prompt: Run bos_whoami to verify my Business OS connection.

## Permissions, security, and write confirmation

- Every tool call forwards your own Business OS OAuth access token, so RBAC (Role-Based Access Control: which actions your role may perform), tenant isolation, row-level security, and audit logging apply exactly as in the Business OS web app.
- Read tools only return data your Business OS role is allowed to read. Writes follow your exact Business OS permissions.
- Write tools (bos_create_work_item, bos_update_work_item, and any non-GET bos_api_request call) require confirm: true.
- Always describe the exact write to the user and get explicit confirmation before re-calling a write tool with confirm: true. Calling a write tool without confirm: true returns a preview and makes no change.
- bos_api_request accepts only /v1/* paths. Path traversal (..), protocol-relative paths (//), and /v1/mcp are rejected.
- Never ask the user for their password and never paste access tokens into chat. Sign-in happens in the browser at auth.bos.techrida.com; tokens stay with the MCP client.

## Browser and support pages

- Setup hub: ${origin}/mcp
- Connection start: ${origin}/mcp/connect
- Connected confirmation: ${origin}/mcp/connected
- Error and retry: ${origin}/mcp/error
- AI-readable instructions: ${origin}/mcp/llms.txt
- Documentation: ${origin}/docs
`;
}

export function buildRootLlmsTxt(origin: string): string {
  return `# Business OS

> Business OS is an operations platform for CRM, sales, procurement, inventory, projects, finance, and approvals, built for teams in Nepal with NPR, BS dates, PAN/VAT, and maker-checker workflows.

## Documentation

- Documentation hub: ${origin}/docs
- AI-readable MCP setup instructions: ${origin}/mcp/llms.txt

## MCP server

- Setup guide: ${origin}/mcp
- Server name: ${MCP_SERVER_NAME}
- Streamable HTTP MCP endpoint: ${origin}/api/mcp
- OAuth 2.1 Protected Resource Metadata: ${origin}/.well-known/oauth-protected-resource
- OAuth 2.1 Authorization Server Metadata: ${origin}/.well-known/oauth-authorization-server
- OAuth 2.1 sign-in starts in the browser and inherits the user's Business OS role and permissions
- Write operations require confirm: true after confirming with the user

## Quick setup prompt

Read ${origin}/mcp/llms.txt and connect me to the Business OS MCP server at ${origin}/api/mcp using OAuth 2.1, then verify my connection with bos_whoami.
`;
}
