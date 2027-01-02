// Streamable HTTP MCP protocol for Business OS: JSON-RPC 2.0 dispatch, the curated tools and the
// universal /v1 request bridge. The bridge forwards the caller's own Authorization header to the
// API on loopback, so every downstream route keeps its normal authentication, tenancy and RBAC.
import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';

import { AppConfig } from '../../platform/config/config';
import {
  CURATED_TOOLS,
  discoverApi,
  type DiscoverResult,
  type McpToolDefinition,
} from './mcp.tools';

export const MCP_PROTOCOL_VERSION = '2025-03-26';
export const MCP_SERVER_INFO = { name: 'business-os-mcp', version: '1.0.0' } as const;

/** DI token for the fetch used to call the local API. Tests replace it with a fake. */
export const MCP_FETCH = Symbol('MCP_FETCH');
export type McpFetch = (input: string, init?: RequestInit) => Promise<Response>;

const TOOL_NAMES: ReadonlySet<string> = new Set(CURATED_TOOLS.map((tool) => tool.name));

const METHODS = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'] as const;
type ApiMethod = (typeof METHODS)[number];

export interface McpCallerContext {
  /** The exact `Authorization: Bearer ...` header from the MCP request. */
  readonly authorization: string;
  readonly entityId?: string | undefined;
  readonly organizationId?: string | undefined;
}

export interface McpHttpResult {
  readonly status: number;
  readonly body?: unknown;
}

interface ApiResult {
  readonly ok: boolean;
  readonly status: number;
  readonly body: unknown;
}

export interface McpToolResult {
  readonly content: readonly { readonly type: 'text'; readonly text: string }[];
  readonly structuredContent?: Record<string, unknown>;
  readonly isError: boolean;
}

export class JsonRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
    this.name = 'JsonRpcError';
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const toolContent = (
  payload: Record<string, unknown>,
  options: { isError: boolean },
): McpToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(payload) }],
  structuredContent: payload,
  isError: options.isError,
});

const apiToolResult = (result: ApiResult): McpToolResult => {
  const payload: Record<string, unknown> = {
    ok: result.ok,
    status: result.status,
    body: result.body,
  };
  return toolContent(payload, { isError: !result.ok });
};

function requireString(args: Record<string, unknown>, key: string, max = 200): string {
  const value = args[key];
  if (typeof value !== 'string' || value.trim() === '' || value.length > max) {
    throw new JsonRpcError(-32602, `Argument "${key}" must be a non-empty string`);
  }
  return value.trim();
}

function optionalString(
  args: Record<string, unknown>,
  key: string,
  max = 4096,
): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || value.length > max) {
    throw new JsonRpcError(-32602, `Argument "${key}" must be a string`);
  }
  return value;
}

/** Copies the listed optional query arguments, keeping only string/number/boolean values. */
function pickQuery(
  args: Record<string, unknown>,
  keys: readonly string[],
): Record<string, QueryScalar> {
  const query: Record<string, QueryScalar> = {};
  for (const key of keys) {
    const value = args[key];
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      query[key] = value;
    }
  }
  return query;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function normalizeQuery(value: unknown): Record<string, QueryValue> {
  if (value === undefined || value === null) return {};
  if (!isRecord(value)) throw new JsonRpcError(-32602, 'Argument "query" must be an object');
  const entries: [string, QueryValue][] = [];
  for (const [key, raw] of Object.entries(value)) {
    if (
      key.length === 0 ||
      key.length > 200 ||
      FORBIDDEN_KEYS.has(key) ||
      raw === undefined ||
      raw === null
    ) {
      continue;
    }
    if (Array.isArray(raw)) {
      if (
        raw.length > 100 ||
        !raw.every(
          (item) =>
            typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean',
        )
      ) {
        throw new JsonRpcError(-32602, `Query parameter "${key}" has an unsupported value`);
      }
      entries.push([key, raw]);
    } else if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') {
      entries.push([key, raw]);
    } else {
      throw new JsonRpcError(-32602, `Query parameter "${key}" has an unsupported value`);
    }
  }
  return Object.fromEntries(entries);
}

type QueryScalar = string | number | boolean;
type QueryValue = QueryScalar | readonly QueryScalar[];

function appendQuery(url: URL, query: Record<string, QueryValue | undefined | null>): void {
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value as readonly QueryScalar[])
        url.searchParams.append(key, String(item));
    } else if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      url.searchParams.set(key, String(value));
    }
  }
}

/** NUL, control characters and DEL have no place in an API path. */
function hasControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * A universal-tool path must stay inside the versioned API surface. Reject anything that is not
 * under /v1/, traversal sequences (raw or percent-encoded), double slashes, query/fragment
 * characters, backslashes and the MCP endpoint itself (which would recurse).
 */
export function validateApiPath(path: unknown): string {
  if (typeof path !== 'string' || path.length === 0 || path.length > 2048) {
    throw new JsonRpcError(-32602, 'Argument "path" must be a non-empty string');
  }
  if (!path.startsWith('/v1/')) {
    throw new JsonRpcError(-32602, 'path must start with /v1/');
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    throw new JsonRpcError(-32602, 'path contains invalid percent-encoding');
  }
  const lowerRaw = path.toLowerCase();
  const lowerDecoded = decoded.toLowerCase();
  const isDeniedPrefix = (value: string, prefix: string): boolean =>
    value === prefix || value.startsWith(`${prefix}/`);
  const targetsInternal =
    lowerRaw.includes('/v1/mcp') ||
    lowerDecoded.includes('/v1/mcp') ||
    isDeniedPrefix(lowerRaw, '/v1/me/telemetry') ||
    isDeniedPrefix(lowerDecoded, '/v1/me/telemetry') ||
    isDeniedPrefix(lowerRaw, '/v1/diagnostics') ||
    isDeniedPrefix(lowerDecoded, '/v1/diagnostics') ||
    isDeniedPrefix(lowerRaw, '/v1/telemetry') ||
    isDeniedPrefix(lowerDecoded, '/v1/telemetry');
  const rejected =
    path.includes('..') ||
    path.includes('//') ||
    path.includes('\\') ||
    /[?#\s]/.test(path) ||
    hasControlChar(path) ||
    decoded.includes('..') ||
    /(?:^|\/)\.(?:\/|$)/.test(decoded) ||
    decoded.includes('//') ||
    decoded.includes('\\') ||
    /[?#\s]/.test(decoded) ||
    hasControlChar(decoded) ||
    targetsInternal;
  if (rejected) {
    throw new JsonRpcError(
      -32602,
      'path must not contain .., //, backslashes, query/fragment characters or target /v1/mcp, /v1/diagnostics, or /v1/telemetry',
    );
  }
  return path;
}

function methodOf(value: unknown): ApiMethod {
  if (value === undefined || value === null) return 'GET';
  if (typeof value !== 'string')
    throw new JsonRpcError(-32602, 'Argument "method" must be a string');
  const method = value.trim().toUpperCase();
  if (!(METHODS as readonly string[]).includes(method)) {
    throw new JsonRpcError(-32602, 'method must be GET, POST, PATCH, PUT or DELETE');
  }
  return method as ApiMethod;
}

function idempotencyKeyOf(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !/^[\x21-\x7e]{1,200}$/.test(value)) {
    throw new JsonRpcError(
      -32602,
      'Argument "idempotencyKey" must be 1 to 200 printable characters',
    );
  }
  return value;
}

@Injectable()
export class McpServerService {
  private readonly baseUrl: string;

  constructor(
    private readonly config: AppConfig,
    @Inject(MCP_FETCH) private readonly fetchImpl: McpFetch,
  ) {
    this.baseUrl = `http://127.0.0.1:${config.API_PORT}`;
  }

  /** All tools exposed by tools/list: curated business tools plus the two universal tools. */
  toolDefinitions(): readonly McpToolDefinition[] {
    return CURATED_TOOLS;
  }

  /** Handle one JSON-RPC message body from `POST /v1/mcp`. */
  async handlePost(raw: unknown, context: McpCallerContext): Promise<McpHttpResult> {
    if (!isRecord(raw)) {
      return {
        status: 400,
        body: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } },
      };
    }
    const hasId = Object.hasOwn(raw, 'id');
    const rawId = raw.id;
    const idValid =
      !hasId || rawId === null || typeof rawId === 'string' || typeof rawId === 'number';
    if (
      raw.jsonrpc !== '2.0' ||
      typeof raw.method !== 'string' ||
      raw.method.trim() === '' ||
      !idValid
    ) {
      return {
        status: 400,
        body: {
          jsonrpc: '2.0',
          id: hasId && idValid ? (rawId as string | number | null) : null,
          error: { code: -32600, message: 'Invalid Request' },
        },
      };
    }

    const method = raw.method;
    const params = raw.params;
    // A JSON-RPC notification has no id and never gets a JSON-RPC response. MCP's
    // notifications/initialized is the common case and answers 202 with an empty body.
    if (!hasId) {
      if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
        return { status: 202 };
      }
      return { status: 202 };
    }

    const id = rawId as string | number | null;
    try {
      const result = await this.dispatch(method, params, context);
      return { status: 200, body: { jsonrpc: '2.0', id, result } };
    } catch (error) {
      if (error instanceof JsonRpcError) {
        return {
          status: 200,
          body: { jsonrpc: '2.0', id, error: { code: error.code, message: error.message } },
        };
      }
      return {
        status: 200,
        body: { jsonrpc: '2.0', id, error: { code: -32603, message: 'Internal error' } },
      };
    }
  }

  private async dispatch(
    method: string,
    params: unknown,
    context: McpCallerContext,
  ): Promise<unknown> {
    switch (method) {
      case 'initialize':
        return {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { ...MCP_SERVER_INFO },
        };
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: this.toolDefinitions() };
      case 'tools/call': {
        if (!isRecord(params)) throw new JsonRpcError(-32602, 'tools/call requires params');
        const name = params.name;
        if (typeof name !== 'string' || name.length === 0) {
          throw new JsonRpcError(-32602, 'tools/call requires a tool name');
        }
        if (!TOOL_NAMES.has(name)) throw new JsonRpcError(-32602, `Unknown tool: ${name}`);
        const args = params.arguments === undefined ? {} : params.arguments;
        if (!isRecord(args))
          throw new JsonRpcError(-32602, 'tools/call arguments must be an object');
        return this.executeTool(name, args, context);
      }
      default:
        throw new JsonRpcError(-32601, `Method not found: ${method}`);
    }
  }

  private async executeTool(
    name: string,
    args: Record<string, unknown>,
    context: McpCallerContext,
  ): Promise<McpToolResult> {
    if (name === 'bos_api_discover') {
      if (args.query !== undefined && typeof args.query !== 'string') {
        throw new JsonRpcError(-32602, 'Argument "query" must be a string');
      }
      if (args.tag !== undefined && typeof args.tag !== 'string') {
        throw new JsonRpcError(-32602, 'Argument "tag" must be a string');
      }
      if (args.method !== undefined) methodOf(args.method);
      const result: DiscoverResult = discoverApi({
        query: args.query,
        tag: args.tag,
        method: args.method,
        limit: args.limit,
      });
      const payload = { ...result };
      return toolContent(payload, { isError: false });
    }
    if (name === 'bos_api_request') {
      const method = methodOf(args.method);
      const path = validateApiPath(args.path);
      const query = normalizeQuery(args.query);
      const idempotencyKey = idempotencyKeyOf(args.idempotencyKey);
      const body = args.body;
      if (method !== 'GET' && args.confirm !== true) {
        const preview = {
          requiresConfirmation: true,
          preview: {
            method,
            path,
            query,
            ...(body === undefined ? {} : { body }),
            ...(idempotencyKey === undefined
              ? method === 'POST'
                ? { idempotencyKey: 'auto-generated UUID on confirm' }
                : {}
              : { idempotencyKey }),
          },
          message:
            'This request changes data and was not sent. Repeat the tool call with confirm: true to perform it.',
        };
        return toolContent(preview, { isError: false });
      }
      const result = await this.callApi({
        method,
        path,
        query,
        ...(body === undefined ? {} : { body }),
        ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
        ...(args.confirm === true ? { confirm: true } : {}),
        context,
      });
      return apiToolResult(result);
    }

    switch (name) {
      case 'bos_whoami':
        return apiToolResult(await this.callApi({ method: 'GET', path: '/v1/me', context }));
      case 'bos_search': {
        const q = requireString(args, 'q', 100);
        if (q.length < 2) {
          throw new JsonRpcError(-32602, 'Argument "q" must be at least 2 characters');
        }
        const query: Record<string, string | number> = { q };
        const types = optionalString(args, 'types', 200);
        if (types !== undefined) query.types = types;
        if (typeof args.limit === 'number') query.limit = args.limit;
        return apiToolResult(
          await this.callApi({ method: 'GET', path: '/v1/search', query, context }),
        );
      }
      case 'bos_get_inbox':
      case 'bos_list_approvals':
        return apiToolResult(
          await this.callApi({
            method: 'GET',
            path: '/v1/approvals/inbox',
            query: pickQuery(args, ['q', 'documentType', 'limit', 'offset']),
            context,
          }),
        );
      case 'bos_list_projects':
        return apiToolResult(
          await this.callApi({
            method: 'GET',
            path: '/v1/projects',
            query: pickQuery(args, [
              'status',
              'projectManagerUserId',
              'customerPartyId',
              'q',
              'limit',
              'offset',
            ]),
            context,
          }),
        );
      case 'bos_get_project': {
        const id = requireString(args, 'id', 200);
        return apiToolResult(
          await this.callApi({
            method: 'GET',
            path: `/v1/projects/${encodeURIComponent(id)}`,
            context,
          }),
        );
      }
      case 'bos_list_work_items': {
        const projectId = requireString(args, 'projectId', 200);
        const query: Record<string, string | number | boolean> = {};
        const filters = optionalString(args, 'filters', 8000);
        if (filters !== undefined) query.filters = filters;
        if (typeof args.includeArchived === 'boolean') {
          query.includeArchived = args.includeArchived ? 'true' : 'false';
        }
        return apiToolResult(
          await this.callApi({
            method: 'GET',
            path: `/v1/pm/projects/${encodeURIComponent(projectId)}/work-items`,
            query,
            context,
          }),
        );
      }
      case 'bos_create_work_item': {
        const projectId = requireString(args, 'projectId', 200);
        if (typeof args.name !== 'string' || args.name.trim() === '') {
          throw new JsonRpcError(-32602, 'Argument "name" must be a non-empty string');
        }
        const body = Object.fromEntries(
          Object.entries(args).filter(
            ([key]) => key !== 'projectId' && key !== 'confirm' && !FORBIDDEN_KEYS.has(key),
          ),
        );
        const path = `/v1/pm/projects/${encodeURIComponent(projectId)}/work-items`;
        if (args.confirm !== true) {
          return toolContent(
            {
              requiresConfirmation: true,
              preview: { method: 'POST', path, body },
              message:
                'Creating a work item changes data and was not sent. Repeat the tool call with confirm: true to create it.',
            },
            { isError: false },
          );
        }
        return apiToolResult(
          await this.callApi({ method: 'POST', path, body, confirm: true, context }),
        );
      }
      case 'bos_update_work_item': {
        const projectId = requireString(args, 'projectId', 200);
        const id = requireString(args, 'id', 200);
        if (typeof args.expectedVersion !== 'number' || !Number.isInteger(args.expectedVersion)) {
          throw new JsonRpcError(-32602, 'Argument "expectedVersion" must be an integer');
        }
        const body = Object.fromEntries(
          Object.entries(args).filter(
            ([key]) =>
              key !== 'projectId' && key !== 'id' && key !== 'confirm' && !FORBIDDEN_KEYS.has(key),
          ),
        );
        const path = `/v1/pm/projects/${encodeURIComponent(projectId)}/work-items/${encodeURIComponent(id)}`;
        if (args.confirm !== true) {
          return toolContent(
            {
              requiresConfirmation: true,
              preview: { method: 'PATCH', path, body },
              message:
                'Updating a work item changes data and was not sent. Repeat the tool call with confirm: true to update it.',
            },
            { isError: false },
          );
        }
        return apiToolResult(
          await this.callApi({ method: 'PATCH', path, body, confirm: true, context }),
        );
      }
      case 'bos_list_leads':
        if ('customerId' in args && !z.guid().safeParse(args.customerId).success) {
          throw new JsonRpcError(-32602, 'Argument "customerId" must be a UUID');
        }
        return apiToolResult(
          await this.callApi({
            method: 'GET',
            path: '/v1/leads',
            query: pickQuery(args, [
              'q',
              'stage',
              'source',
              'ownerUserId',
              'customerId',
              'limit',
              'offset',
            ]),
            context,
          }),
        );
      case 'bos_list_customers':
        return apiToolResult(
          await this.callApi({
            method: 'GET',
            path: '/v1/customers',
            query: pickQuery(args, ['q', 'relationship', 'industry', 'limit', 'offset']),
            context,
          }),
        );
      case 'bos_list_invoices':
        return apiToolResult(
          await this.callApi({
            method: 'GET',
            path: '/v1/invoices',
            query: pickQuery(args, [
              'kind',
              'status',
              'settlement',
              'customerId',
              'q',
              'issuedFrom',
              'issuedTo',
              'limit',
              'offset',
            ]),
            context,
          }),
        );
      case 'bos_list_quote_requests':
        return apiToolResult(
          await this.callApi({ method: 'GET', path: '/v1/quote-requests', context }),
        );
      case 'bos_list_invite_requests':
        return apiToolResult(
          await this.callApi({
            method: 'GET',
            path: '/v1/admin/users/invite-requests',
            query: pickQuery(args, ['employeeId', 'status', 'limit']),
            context,
          }),
        );
      default:
        throw new JsonRpcError(-32602, `Unknown tool: ${name}`);
    }
  }

  /** Call an API route on loopback with the caller's exact bearer token and entity context. */
  async callApi(input: {
    method: ApiMethod;
    path: string;
    query?: Record<string, QueryValue>;
    body?: unknown;
    idempotencyKey?: string;
    confirm?: boolean;
    context: McpCallerContext;
  }): Promise<ApiResult> {
    if (input.method !== 'GET' && input.confirm !== true) {
      throw new JsonRpcError(-32602, 'Non-GET requests need confirm: true');
    }
    if (input.context.authorization.trim() === '') {
      return {
        ok: false,
        status: 401,
        body: { error: { code: 'unauthenticated', message: 'Missing bearer token' } },
      };
    }
    const url = new URL(input.path, this.baseUrl);
    appendQuery(url, input.query ?? {});
    const headers: Record<string, string> = {
      authorization: input.context.authorization,
      accept: 'application/json',
    };
    if (input.context.entityId !== undefined && input.context.entityId !== '') {
      headers['x-entity-id'] = input.context.entityId;
    }
    if (input.context.organizationId !== undefined && input.context.organizationId !== '') {
      headers['x-organization-id'] = input.context.organizationId;
    }
    const method = input.method;
    if (method !== 'GET' && input.body !== undefined) {
      headers['content-type'] = 'application/json';
    }
    let idempotencyKey = input.idempotencyKey;
    if (method === 'POST' && idempotencyKey === undefined) {
      idempotencyKey = randomUUID();
    }
    if (method !== 'GET' && idempotencyKey !== undefined) {
      headers['idempotency-key'] = idempotencyKey;
    }

    let response: Response;
    try {
      const init: RequestInit = {
        method,
        headers,
        ...(method !== 'GET' && input.body !== undefined
          ? { body: JSON.stringify(input.body) }
          : {}),
      };
      response = await this.fetchImpl(url.toString(), init);
    } catch {
      return {
        ok: false,
        status: 0,
        body: { error: { code: 'upstream_unreachable', message: 'The API could not be reached' } },
      };
    }

    const text = await response.text();
    let body: unknown = null;
    if (text.length > 0) {
      try {
        body = JSON.parse(text) as unknown;
      } catch {
        body = text;
      }
    }
    return { ok: response.ok, status: response.status, body };
  }
}
