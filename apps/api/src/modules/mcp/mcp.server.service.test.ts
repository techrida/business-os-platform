import type { AppConfig } from '../../platform/config/config';
import { describe, expect, it, vi } from 'vitest';

import { McpServerService, validateApiPath, type McpCallerContext } from './mcp.server.service';

const config = { API_PORT: 3123 } as unknown as AppConfig;
const AUTH = 'Bearer exact.caller.token';
const CONTEXT: McpCallerContext = {
  authorization: AUTH,
  entityId: '11111111-1111-4111-8111-111111111111',
  organizationId: 'org-from-header',
};

type FetchCall = { url: string; init: RequestInit | undefined };

function fakeFetch(responder?: (call: FetchCall) => Response | Promise<Response>) {
  const calls: FetchCall[] = [];
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const call = { url, init };
    calls.push(call);
    if (responder !== undefined) return responder(call);
    return Response.json({ ok: true });
  });
  const service = new McpServerService(config, fn);
  return { service, fn, calls };
}

const rpc = (method: string, params: unknown = {}, id: number | string = 1) => ({
  jsonrpc: '2.0',
  id,
  method,
  params,
});

const callTool = (name: string, args: Record<string, unknown> = {}, id = 1) =>
  rpc('tools/call', { name, arguments: args }, id);

const jsonBodyOf = (body: unknown): unknown => {
  if (typeof body !== 'string') throw new Error('Expected a JSON string body');
  return JSON.parse(body) as unknown;
};

function resultOf(response: { status: number; body?: unknown }): Record<string, unknown> {
  expect(response.status).toBe(200);
  return response.body as Record<string, unknown>;
}

function toolPayload(response: { status: number; body?: unknown }): Record<string, unknown> {
  const body = resultOf(response);
  expect(body.error).toBeUndefined();
  const result = body.result as Record<string, unknown>;
  return result.structuredContent as Record<string, unknown>;
}

describe('MCP JSON-RPC protocol', () => {
  it('answers initialize with the fixed server capabilities', async () => {
    const { service, fn } = fakeFetch();
    const response = await service.handlePost(rpc('initialize'), CONTEXT);
    expect(resultOf(response)).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2025-03-26',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'business-os-mcp', version: '1.0.0' },
      },
    });
    expect(fn).not.toHaveBeenCalled();
  });

  it('answers notifications/initialized with 202 and no body', async () => {
    const { service } = fakeFetch();
    const response = await service.handlePost(
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      CONTEXT,
    );
    expect(response).toEqual({ status: 202 });
  });

  it('answers ping with an empty result', async () => {
    const { service } = fakeFetch();
    expect(resultOf(await service.handlePost(rpc('ping'), CONTEXT))).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {},
    });
  });

  it('lists the 14 curated tools plus the 2 universal tools', async () => {
    const { service } = fakeFetch();
    const body = resultOf(await service.handlePost(rpc('tools/list'), CONTEXT));
    const tools = (body.result as { tools: { name: string; inputSchema: unknown }[] }).tools;
    expect(tools.map((tool) => tool.name)).toEqual([
      'bos_whoami',
      'bos_search',
      'bos_get_inbox',
      'bos_list_projects',
      'bos_get_project',
      'bos_list_work_items',
      'bos_create_work_item',
      'bos_update_work_item',
      'bos_list_leads',
      'bos_list_customers',
      'bos_list_invoices',
      'bos_list_approvals',
      'bos_list_quote_requests',
      'bos_list_invite_requests',
      'bos_api_discover',
      'bos_api_request',
    ]);
    for (const tool of tools) {
      expect(tool.inputSchema).toMatchObject({ type: 'object' });
    }
    const leads = tools.find((tool) => tool.name === 'bos_list_leads');
    expect(leads?.inputSchema).toMatchObject({
      properties: { customerId: { type: 'string' } },
    });
  });

  it('returns a JSON-RPC error for unknown methods and unknown tools', async () => {
    const { service } = fakeFetch();
    const method = resultOf(await service.handlePost(rpc('does/not/exist'), CONTEXT));
    expect(method.error).toMatchObject({ code: -32601 });
    const tool = resultOf(await service.handlePost(callTool('nope'), CONTEXT));
    expect(tool.error).toMatchObject({ code: -32602 });
  });

  it('rejects a non-JSON-RPC envelope', async () => {
    const { service } = fakeFetch();
    const response = await service.handlePost({ hello: 'world' }, CONTEXT);
    expect(response.status).toBe(400);
    expect((response.body as { error: { code: number } }).error.code).toBe(-32600);
  });
});

describe('curated tools and the local API bridge', () => {
  it('bos_whoami forwards the exact Authorization and entity headers to loopback /v1/me', async () => {
    const { service, fn } = fakeFetch(() => Response.json({ userId: 'u1' }));
    const response = await service.handlePost(callTool('bos_whoami'), CONTEXT);
    expect(response.status).toBe(200);
    expect(toolPayload(response)).toEqual({ ok: true, status: 200, body: { userId: 'u1' } });
    expect(fn).toHaveBeenCalledTimes(1);
    const [url, init] = fn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:3123/v1/me');
    expect(init.method).toBe('GET');
    expect(init.headers).toMatchObject({
      authorization: AUTH,
      'x-entity-id': CONTEXT.entityId,
      'x-organization-id': CONTEXT.organizationId,
    });
  });

  it('maps each curated tool to its verified API route', async () => {
    const cases: {
      name: string;
      args: Record<string, unknown>;
      method: string;
      path: string;
    }[] = [
      { name: 'bos_search', args: { q: 'techrida' }, method: 'GET', path: '/v1/search?q=techrida' },
      {
        name: 'bos_get_inbox',
        args: { limit: 5 },
        method: 'GET',
        path: '/v1/approvals/inbox?limit=5',
      },
      { name: 'bos_list_approvals', args: {}, method: 'GET', path: '/v1/approvals/inbox' },
      {
        name: 'bos_list_projects',
        args: { q: 'site' },
        method: 'GET',
        path: '/v1/projects?q=site',
      },
      { name: 'bos_get_project', args: { id: 'p-1' }, method: 'GET', path: '/v1/projects/p-1' },
      {
        name: 'bos_list_work_items',
        args: { projectId: 'p-1', includeArchived: true },
        method: 'GET',
        path: '/v1/pm/projects/p-1/work-items?includeArchived=true',
      },
      {
        name: 'bos_list_leads',
        args: { stage: 'new' },
        method: 'GET',
        path: '/v1/leads?stage=new',
      },
      {
        name: 'bos_list_leads',
        args: { customerId: '4a5b6c7d-8e9f-4a1b-9c2d-3e4f5a6b7c8d' },
        method: 'GET',
        path: '/v1/leads?customerId=4a5b6c7d-8e9f-4a1b-9c2d-3e4f5a6b7c8d',
      },
      {
        name: 'bos_list_customers',
        args: { relationship: 'customer' },
        method: 'GET',
        path: '/v1/customers?relationship=customer',
      },
      {
        name: 'bos_list_invoices',
        args: { status: 'issued' },
        method: 'GET',
        path: '/v1/invoices?status=issued',
      },
      {
        name: 'bos_list_quote_requests',
        args: {},
        method: 'GET',
        path: '/v1/quote-requests',
      },
      {
        name: 'bos_list_invite_requests',
        args: { status: 'pending_approval', limit: 25 },
        method: 'GET',
        path: '/v1/admin/users/invite-requests?status=pending_approval&limit=25',
      },
    ];
    for (const testCase of cases) {
      const { service, fn } = fakeFetch(() => Response.json([]));
      const response = await service.handlePost(callTool(testCase.name, testCase.args), CONTEXT);
      expect(response.status).toBe(200);
      const [url, init] = fn.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(`http://127.0.0.1:3123${testCase.path}`);
      expect(init.method).toBe(testCase.method);
    }
  });

  it('forwards the caller tenant headers for new read tools without widening authz', async () => {
    const { service, fn } = fakeFetch(() => Response.json({ items: [] }));
    await service.handlePost(callTool('bos_list_quote_requests'), CONTEXT);
    await service.handlePost(callTool('bos_list_invite_requests', { employeeId: 'e-1' }), CONTEXT);
    expect(fn).toHaveBeenCalledTimes(2);
    for (const [, init] of fn.mock.calls as [string, RequestInit][]) {
      expect(init.method).toBe('GET');
      expect(init.headers).toMatchObject({
        authorization: AUTH,
        'x-entity-id': CONTEXT.entityId,
        'x-organization-id': CONTEXT.organizationId,
      });
    }
  });

  it('rejects invalid customer filters without running an unfiltered lead search', async () => {
    const { service, fn } = fakeFetch();
    for (const customerId of [null, '', 'bad', ['4a5b6c7d-8e9f-4a1b-9c2d-3e4f5a6b7c8d']]) {
      const response = await service.handlePost(
        callTool('bos_list_leads', { customerId }),
        CONTEXT,
      );
      expect(resultOf(response).error).toMatchObject({ code: -32602 });
    }
    expect(fn).not.toHaveBeenCalled();
  });

  it('rejects a search query shorter than 2 characters without calling the API', async () => {
    const { service, fn } = fakeFetch();
    const response = await service.handlePost(callTool('bos_search', { q: 'a' }), CONTEXT);
    const body = resultOf(response);
    expect(body.error).toMatchObject({ code: -32602 });
    expect(fn).not.toHaveBeenCalled();
  });

  it('maps API failures to isError: true with the status and body kept', async () => {
    const { service } = fakeFetch(() =>
      Response.json({ error: { code: 'forbidden', message: 'Forbidden' } }, { status: 403 }),
    );
    const response = await service.handlePost(callTool('bos_get_inbox'), CONTEXT);
    const body = resultOf(response);
    const result = body.result as { isError: boolean; structuredContent: Record<string, unknown> };
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      ok: false,
      status: 403,
      body: { error: { code: 'forbidden' } },
    });
  });
});

describe('write confirmation guards', () => {
  it('bos_create_work_item previews without confirm and sends POST with auto Idempotency-Key on confirm', async () => {
    const { service, fn } = fakeFetch(() => Response.json({ id: 'wi-1' }, { status: 201 }));
    const args = { projectId: 'p-1', name: 'Fix roof', priority: 'high' };

    const previewResponse = await service.handlePost(
      callTool('bos_create_work_item', args),
      CONTEXT,
    );
    const previewBody = resultOf(previewResponse);
    const preview = previewBody.result as {
      isError: boolean;
      structuredContent: {
        requiresConfirmation: boolean;
        preview: { method: string; path: string; body: Record<string, unknown> };
      };
    };
    expect(preview.isError).toBe(false);
    expect(preview.structuredContent.requiresConfirmation).toBe(true);
    expect(preview.structuredContent.preview).toMatchObject({
      method: 'POST',
      path: '/v1/pm/projects/p-1/work-items',
      body: { name: 'Fix roof', priority: 'high' },
    });
    expect(fn).not.toHaveBeenCalled();

    await service.handlePost(callTool('bos_create_work_item', { ...args, confirm: true }), CONTEXT);
    expect(fn).toHaveBeenCalledTimes(1);
    const [url, init] = fn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:3123/v1/pm/projects/p-1/work-items');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({ authorization: AUTH, 'content-type': 'application/json' });
    expect((init.headers as Record<string, string>)['idempotency-key']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(jsonBodyOf(init.body)).toEqual({ name: 'Fix roof', priority: 'high' });
  });

  it('bos_update_work_item previews without confirm and sends PATCH on confirm', async () => {
    const { service, fn } = fakeFetch(() => Response.json({ id: 'wi-1' }));
    const args = {
      projectId: 'p-1',
      id: 'wi-1',
      expectedVersion: 2,
      stateId: 'done',
    };
    const preview = resultOf(
      await service.handlePost(callTool('bos_update_work_item', args), CONTEXT),
    );
    const previewResult = preview.result as {
      isError: boolean;
      structuredContent: { requiresConfirmation: boolean };
    };
    expect(previewResult.isError).toBe(false);
    expect(previewResult.structuredContent.requiresConfirmation).toBe(true);
    expect(fn).not.toHaveBeenCalled();

    await service.handlePost(callTool('bos_update_work_item', { ...args, confirm: true }), CONTEXT);
    const [url, init] = fn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:3123/v1/pm/projects/p-1/work-items/wi-1');
    expect(init.method).toBe('PATCH');
    expect(jsonBodyOf(init.body)).toEqual({ expectedVersion: 2, stateId: 'done' });
  });
});

describe('bos_api_request', () => {
  it('returns a non-error preview for non-GET requests without confirm', async () => {
    const { service, fn } = fakeFetch();
    const response = await service.handlePost(
      callTool('bos_api_request', {
        method: 'POST',
        path: '/v1/leads',
        body: { name: 'New lead' },
      }),
      CONTEXT,
    );
    const result = resultOf(response).result as {
      isError: boolean;
      structuredContent: { requiresConfirmation: boolean; preview: Record<string, unknown> };
    };
    expect(result.isError).toBe(false);
    expect(result.structuredContent.requiresConfirmation).toBe(true);
    expect(result.structuredContent.preview).toMatchObject({
      method: 'POST',
      path: '/v1/leads',
      body: { name: 'New lead' },
    });
    expect(fn).not.toHaveBeenCalled();
  });

  it('sends a confirmed POST with an automatic Idempotency-Key and supports provided keys', async () => {
    const { service, fn } = fakeFetch(() => Response.json({ id: 'lead-1' }, { status: 201 }));
    const response = await service.handlePost(
      callTool('bos_api_request', {
        method: 'POST',
        path: '/v1/leads',
        body: { name: 'New lead' },
        confirm: true,
      }),
      CONTEXT,
    );
    expect(toolPayload(response)).toMatchObject({ ok: true, status: 201 });
    const [url, init] = fn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:3123/v1/leads');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['idempotency-key']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(jsonBodyOf(init.body)).toEqual({ name: 'New lead' });

    await service.handlePost(
      callTool('bos_api_request', {
        method: 'POST',
        path: '/v1/leads',
        body: { name: 'Second' },
        idempotencyKey: 'my-key-123',
        confirm: true,
      }),
      CONTEXT,
    );
    const second = fn.mock.calls[1]?.[1] as RequestInit;
    expect((second.headers as Record<string, string>)['idempotency-key']).toBe('my-key-123');
  });

  it('sends GET without confirm, builds repeated query params and forwards context headers', async () => {
    const { service, fn } = fakeFetch(() => Response.json({ items: [] }));
    const response = await service.handlePost(
      callTool('bos_api_request', {
        path: '/v1/invoices',
        query: { status: ['issued', 'paid'], limit: 5, q: 'x' },
      }),
      CONTEXT,
    );
    expect(toolPayload(response).status).toBe(200);
    const [url, init] = fn.mock.calls[0] as [string, RequestInit];
    const parsed = new URL(url);
    expect(`${parsed.origin}${parsed.pathname}`).toBe('http://127.0.0.1:3123/v1/invoices');
    expect(parsed.searchParams.getAll('status')).toEqual(['issued', 'paid']);
    expect(parsed.searchParams.get('limit')).toBe('5');
    expect(parsed.searchParams.get('q')).toBe('x');
    expect(init.method).toBe('GET');
    expect(init.headers).toMatchObject({
      authorization: AUTH,
      'x-entity-id': CONTEXT.entityId,
      'x-organization-id': CONTEXT.organizationId,
    });
  });

  it('requires confirm for PATCH, PUT and DELETE too', async () => {
    const { service, fn } = fakeFetch();
    for (const method of ['PATCH', 'PUT', 'DELETE']) {
      const response = await service.handlePost(
        callTool('bos_api_request', { method, path: '/v1/leads/lead-1' }),
        CONTEXT,
      );
      const result = resultOf(response).result as {
        isError: boolean;
        structuredContent: Record<string, unknown>;
      };
      expect(result.isError).toBe(false);
      expect(result.structuredContent.requiresConfirmation).toBe(true);
    }
    expect(fn).not.toHaveBeenCalled();
  });

  it.each([
    '/v2/leads',
    'v1/leads',
    '/v1/../v1/me',
    '/v1/leads/../../me',
    '/v1//me',
    '/v1/%2e%2e/me',
    '/v1/leads?x=1',
    '/v1/leads#x',
    '/v1/mcp',
    '/v1/mcp/oauth/token',
    '/v1/mcp/../me',
    '/v1/leads/\\..\\me',
  ])('rejects the unsafe path %s without calling the API', async (path) => {
    const { service, fn } = fakeFetch();
    const response = await service.handlePost(callTool('bos_api_request', { path }), CONTEXT);
    const body = resultOf(response);
    expect(body.error).toMatchObject({ code: -32602 });
    expect(fn).not.toHaveBeenCalled();
  });

  it('validateApiPath rejects encoded traversal and accepts ordinary concrete paths', () => {
    expect(validateApiPath('/v1/projects/p-1')).toBe('/v1/projects/p-1');
    expect(() => validateApiPath('/v1/projects/%2E%2E/me')).toThrow();
    expect(() => validateApiPath('https://evil.example.com/v1/me')).toThrow();
  });
});

describe('bos_api_discover', () => {
  it('searches the published OpenAPI routes and the built-in route index', async () => {
    const { service, fn } = fakeFetch();
    const published = toolPayload(
      await service.handlePost(callTool('bos_api_discover', { query: 'public/leads' }), CONTEXT),
    );
    const publishedRoutes = published.routes as { method: string; path: string; source: string }[];
    expect(publishedRoutes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: 'POST',
          path: '/v1/public/leads',
          source: 'published-openapi',
        }),
      ]),
    );

    const projects = toolPayload(
      await service.handlePost(
        callTool('bos_api_discover', { tag: 'projects', method: 'POST' }),
        CONTEXT,
      ),
    );
    const projectRoutes = projects.routes as { method: string; path: string }[];
    expect(projectRoutes.length).toBeGreaterThan(0);
    expect(projectRoutes.every((route) => route.method === 'POST')).toBe(true);
    expect(projectRoutes.some((route) => route.path === '/v1/projects')).toBe(true);

    const tools = toolPayload(
      await service.handlePost(callTool('bos_api_discover', { query: 'work item' }), CONTEXT),
    );
    expect((tools.tools as { name: string }[]).map((tool) => tool.name)).toContain(
      'bos_create_work_item',
    );
    expect(fn).not.toHaveBeenCalled();
  });

  it('discovers the new quote-request, client-catalog, portal KYB, employee and invite-request routes', async () => {
    const { service } = fakeFetch();
    const queries = [
      ['/v1/quote-requests', 'quote request'],
      ['/v1/portal/quote-requests', 'portal quote request'],
      ['/v1/settings/client-catalog', 'client-catalog'],
      ['/v1/portal/kyb', 'KYB'],
      ['/v1/portal/kyb-status', 'kyb-status'],
      ['/v1/employees/next-number', 'employees/next-number'],
      ['/v1/admin/users/invite-requests', 'invite-requests'],
      ['/v1/admin/users/:id/resend-invite', 'resend-invite'],
    ];
    for (const [path, query] of queries) {
      const payload = toolPayload(
        await service.handlePost(callTool('bos_api_discover', { query }), CONTEXT),
      );
      const routes = payload.routes as { path: string; source: string }[];
      expect(routes.some((route) => route.path === path)).toBe(true);
    }

    const admin = toolPayload(
      await service.handlePost(callTool('bos_api_discover', { tag: 'admin' }), CONTEXT),
    );
    const adminRoutes = admin.routes as { path: string }[];
    expect(adminRoutes.some((route) => route.path === '/v1/admin/users/invite-requests')).toBe(
      true,
    );
    expect(adminRoutes.some((route) => route.path === '/v1/admin/users/:id/resend-invite')).toBe(
      true,
    );

    const tools = toolPayload(
      await service.handlePost(callTool('bos_api_discover', { query: 'quote request' }), CONTEXT),
    );
    expect((tools.tools as { name: string }[]).map((tool) => tool.name)).toContain(
      'bos_list_quote_requests',
    );

    const opportunities = toolPayload(
      await service.handlePost(callTool('bos_api_discover', { tag: 'opportunities' }), CONTEXT),
    );
    const opportunityRoutes = opportunities.routes as { path: string; tag: string }[];
    expect(opportunityRoutes.some((route) => route.path === '/v1/opportunities')).toBe(true);
    expect(opportunityRoutes.some((route) => route.path === '/v1/opportunities/:id/stage')).toBe(
      true,
    );
  });

  it('blocks /v1/diagnostics and /v1/telemetry including encoded and mixed-case variants', async () => {
    const blocked = [
      '/v1/me/telemetry',
      '/v1/me/%74elemetry',
      '/v1/./diagnostics/search',
      '/v1/%2e/diagnostics/search',
      '/v1/diagnostics',
      '/v1/diagnostics/search',
      '/v1/diagnostics/export',
      '/v1/diagnostics/policy',
      '/v1/DIAGNOSTICS/search',
      '/v1/%64iagnostics/search',
      '/v1/telemetry',
      '/v1/telemetry/activity',
      '/v1/TELEMETRY/vitals',
      '/v1/%74elemetry/errors',
    ];
    for (const path of blocked) {
      expect(() => validateApiPath(path), path).toThrow();
    }
    expect(validateApiPath('/v1/diagnostics-docs')).toBe('/v1/diagnostics-docs');

    const { service, fn } = fakeFetch();
    const res = resultOf(
      await service.handlePost(
        callTool('bos_api_request', { method: 'POST', path: '/v1/diagnostics/search', body: {} }),
        CONTEXT,
      ),
    );
    expect(res.error).toMatchObject({ code: -32602 });
    expect(fn).not.toHaveBeenCalled();
  });
});
