import { afterEach, describe, expect, it } from 'vitest';
import { CURATED_MCP_TOOLS, UNIVERSAL_MCP_TOOLS } from '@/components/mcp/constants';
import { resolveDocsOrigin } from '@/components/mcp/llms-content';
import { GET as getRootLlms } from '@/app/llms.txt/route';
import { GET as getMcpLlms } from './route';

const originalPublicUrl = process.env.DOCS_PUBLIC_URL;

afterEach(() => {
  if (originalPublicUrl === undefined) delete process.env.DOCS_PUBLIC_URL;
  else process.env.DOCS_PUBLIC_URL = originalPublicUrl;
});

describe('GET /mcp/llms.txt', () => {
  it('returns plain text with cache headers and the default production origin', async () => {
    delete process.env.DOCS_PUBLIC_URL;
    const response = getMcpLlms(new Request('https://internal:3005/mcp/llms.txt'));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('public, max-age=300');

    const body = await response.text();
    expect(body).toContain('Server name: business-os');
    expect(body).toContain('MCP endpoint: https://bos.techrida.com/api/mcp');
    expect(body).toContain('https://bos.techrida.com/.well-known/oauth-protected-resource');
    expect(body).toContain('https://bos.techrida.com/.well-known/oauth-authorization-server');
    expect(body).toContain('POST https://bos.techrida.com/api/mcp/oauth/register');
    expect(body).toContain('https://bos.techrida.com/mcp/llms.txt');
  });

  it('lists all 14 curated tools and both universal OpenAPI tools', async () => {
    delete process.env.DOCS_PUBLIC_URL;
    const response = getMcpLlms(new Request('https://bos.techrida.com/mcp/llms.txt'));
    const body = await response.text();

    expect(CURATED_MCP_TOOLS).toHaveLength(14);
    expect(UNIVERSAL_MCP_TOOLS).toHaveLength(2);
    for (const tool of [...CURATED_MCP_TOOLS, ...UNIVERSAL_MCP_TOOLS]) {
      expect(body).toContain(`- ${tool.name}:`);
    }
    expect(body).toContain('Curated tools (14)');
    expect(body).toContain('bos_whoami');
    expect(body).toContain('bos_list_quote_requests');
    expect(body).toContain('bos_list_invite_requests');
    expect(body).toContain('bos_api_discover');
    expect(body).toContain('bos_api_request');
    expect(body).toContain('confirm: true');
  });

  it('includes copy-paste setup for Claude Code, Cursor, and generic Streamable HTTP clients', async () => {
    delete process.env.DOCS_PUBLIC_URL;
    const response = getMcpLlms(new Request('https://bos.techrida.com/mcp/llms.txt'));
    const body = await response.text();

    expect(body).toContain(
      'claude mcp add --transport http business-os https://bos.techrida.com/api/mcp',
    );
    expect(body).toContain('"mcpServers": {');
    expect(body).toContain('"url": "https://bos.techrida.com/api/mcp"');
    expect(body).toContain('Transport: Streamable HTTP');
    expect(body).toContain('Codex / Antigravity / generic Streamable HTTP client');
  });

  it('uses the request Host header for dynamic origin awareness', async () => {
    delete process.env.DOCS_PUBLIC_URL;
    const response = getMcpLlms(
      new Request('https://docs.staging.example.com/mcp/llms.txt', {
        headers: { host: 'docs.staging.example.com' },
      }),
    );
    const body = await response.text();

    expect(body).toContain('MCP endpoint: https://docs.staging.example.com/api/mcp');
    expect(body).toContain(
      'claude mcp add --transport http business-os https://docs.staging.example.com/api/mcp',
    );
    expect(body).not.toContain('https://bos.techrida.com');
  });

  it('prefers DOCS_PUBLIC_URL over the Host header and trims trailing slashes', async () => {
    process.env.DOCS_PUBLIC_URL = 'https://docs.example.com/';
    const response = getMcpLlms(
      new Request('https://evil.example/mcp/llms.txt', {
        headers: { host: 'evil.example' },
      }),
    );
    const body = await response.text();

    expect(body).toContain('MCP endpoint: https://docs.example.com/api/mcp');
    expect(body).not.toContain('evil.example');
  });

  it('honours x-forwarded-proto and localhost origin', async () => {
    delete process.env.DOCS_PUBLIC_URL;
    const response = getMcpLlms(
      new Request('https://bos.localhost/mcp/llms.txt', {
        headers: { host: 'bos.localhost:3005', 'x-forwarded-proto': 'http' },
      }),
    );
    const body = await response.text();

    expect(body).toContain('MCP endpoint: http://bos.localhost:3005/api/mcp');
  });

  it('rejects malformed Host headers and falls back to the production origin', async () => {
    delete process.env.DOCS_PUBLIC_URL;
    const response = getMcpLlms(
      new Request('https://internal/mcp/llms.txt', {
        headers: { host: 'evil.example/path' },
      }),
    );
    const body = await response.text();

    expect(body).toContain('MCP endpoint: https://bos.techrida.com/api/mcp');
  });
});

describe('GET /llms.txt', () => {
  it('summarizes docs and MCP setup with plain-text headers', async () => {
    delete process.env.DOCS_PUBLIC_URL;
    const response = getRootLlms(new Request('https://bos.techrida.com/llms.txt'));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('public, max-age=300');

    const body = await response.text();
    expect(body).toContain('https://bos.techrida.com/docs');
    expect(body).toContain('https://bos.techrida.com/mcp');
    expect(body).toContain('https://bos.techrida.com/mcp/llms.txt');
    expect(body).toContain('https://bos.techrida.com/api/mcp');
  });

  it('uses the request Host header for dynamic origin awareness', async () => {
    delete process.env.DOCS_PUBLIC_URL;
    const response = getRootLlms(
      new Request('https://docs.example.com/llms.txt', {
        headers: { host: 'docs.example.com' },
      }),
    );
    const body = await response.text();

    expect(body).toContain('https://docs.example.com/docs');
    expect(body).toContain('https://docs.example.com/mcp/llms.txt');
    expect(body).not.toContain('bos.techrida.com');
  });

  it('prefers DOCS_PUBLIC_URL over the Host header', async () => {
    process.env.DOCS_PUBLIC_URL = 'https://docs.example.com';
    const response = getRootLlms(
      new Request('https://other.example/llms.txt', {
        headers: { host: 'other.example' },
      }),
    );
    const body = await response.text();

    expect(body).toContain('https://docs.example.com/docs');
    expect(body).not.toContain('other.example');
  });
});

describe('resolveDocsOrigin', () => {
  it('ignores invalid DOCS_PUBLIC_URL values', () => {
    expect(resolveDocsOrigin(new Request('https://internal/'), 'not a url')).toBe(
      'https://bos.techrida.com',
    );
    expect(resolveDocsOrigin(new Request('https://internal/'), 'javascript:alert(1)')).toBe(
      'https://bos.techrida.com',
    );
  });

  it('uses the request URL protocol when the Host matches', () => {
    expect(
      resolveDocsOrigin(
        new Request('http://localhost:3005/mcp/llms.txt', {
          headers: { host: 'localhost:3005' },
        }),
        '',
      ),
    ).toBe('http://localhost:3005');
  });
});
