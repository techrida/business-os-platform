import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { callOf, ID, IDEM, json, session, stubPortalEnv } from '@/lib/billing-test-support';
import type { Session } from '@/lib/session';
import { SessionUnavailableError } from '@/lib/session-unavailable';

import { GET as listUsers } from '../users/route';
import { GET as comments, POST as comment } from './[id]/comments/route';
import { GET as download } from './[id]/documents/[documentId]/download/route';
import { GET as preview } from './[id]/documents/[documentId]/preview/route';
import { POST as upload } from './[id]/files/[ownerType]/[ownerId]/route';
import { POST as observe } from './[id]/uat/[sessionId]/observations/route';
import { POST as signOff } from './[id]/uat/[sessionId]/sign-off/route';
import { GET as uploadStatus } from './[id]/uploads/[documentId]/route';

vi.mock('server-only', () => ({}));
const getSession = vi.hoisted(() => vi.fn<() => Promise<Session | null>>());
vi.mock('@/lib/session', () => ({ getSession }));

const fetchMock = vi.fn<typeof fetch>();
const origin = 'https://app.test';
const req = new Request(origin);
const ctx = { params: Promise.resolve({ id: ID, documentId: IDEM, sessionId: IDEM }) };
const link = { url: '/v1/files/sample', expiresAt: '2026-12-01T00:00:00Z' };

function mutation(body: unknown, headers?: HeadersInit) {
  const h = new Headers(headers);
  if (!h.has('origin')) h.set('origin', origin);
  h.set('content-type', 'application/json');
  return new Request(origin, { method: 'POST', body: JSON.stringify(body), headers: h });
}

beforeEach(() => {
  stubPortalEnv();
  getSession.mockReset().mockResolvedValue(session);
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('customer project routes', () => {
  it('requires same-origin writes before checking the session', async () => {
    for (const headers of [new Headers({ origin: 'https://another.test' }), new Headers()]) {
      const response = await comment(new Request(origin, { method: 'POST', headers }), ctx);
      expect(response.status).toBe(403);
    }
    expect(getSession).not.toHaveBeenCalled();
  });

  it('distinguishes signed-out, foreign, missing, and temporarily unavailable sessions', async () => {
    getSession.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...session, orgKind: 'vendor' });
    expect((await comments(req, ctx)).status).toBe(401);
    expect((await comments(req, ctx)).status).toBe(404);
    expect((await comments(req, { params: Promise.resolve({ id: 'invalid' }) })).status).toBe(404);
    getSession.mockRejectedValueOnce(new SessionUnavailableError());
    const res = await comments(req, ctx);
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('1');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('requires a company administrator to list users', async () => {
    expect((await listUsers()).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
    getSession.mockResolvedValue({ ...session, roles: ['customer_admin'] });
    fetchMock.mockResolvedValueOnce(json([]));
    expect(await (await listUsers()).json()).toEqual([]);
  });

  it('forwards a stable comment key and returns the public comment', async () => {
    const body = { body: 'Review complete.' };
    expect((await comment(mutation(body), ctx)).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
    const dto = {
      ...body,
      id: ID,
      authorKind: 'customer',
      authorName: 'Sam',
      createdAt: link.expiresAt,
    };
    fetchMock.mockResolvedValueOnce(json(dto));
    const response = await comment(mutation(body, { 'idempotency-key': IDEM }), ctx);
    expect(await response.json()).toEqual(dto);
    expect(callOf(fetchMock).headers.get('idempotency-key')).toBe(IDEM);
  });

  it('refuses a JSON body over 16 KB before reading it all or calling the API', async () => {
    const big = { body: 'x'.repeat(17 * 1024) };
    const declared = await comment(mutation(big, { 'idempotency-key': IDEM }), ctx);
    expect(declared.status).toBe(413);
    const bytes = new TextEncoder().encode(JSON.stringify(big));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let at = 0; at < bytes.length; at += 1024)
          controller.enqueue(bytes.slice(at, at + 1024));
        controller.close();
      },
    });
    const undeclared = await comment(
      new Request(origin, {
        method: 'POST',
        body: stream,
        headers: { origin, 'content-type': 'application/json', 'idempotency-key': IDEM },
        duplex: 'half',
      } as RequestInit),
      ctx,
    );
    expect(undeclared.status).toBe(413);
    expect(await undeclared.json()).toEqual({
      error: 'This request is too long. Shorten the text and try again.',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers a new observation with the session as the API now stores it', async () => {
    const stored = {
      id: IDEM,
      title: 'Checkout review',
      status: 'sent_to_customer',
      version: 9,
      sentAt: null,
      milestoneTitle: null,
      testCases: [],
      observations: [{ id: ID, description: 'Clipped total', severity: 'major', status: 'open' }],
      documents: [],
    };
    fetchMock
      .mockResolvedValueOnce(json(stored.observations[0]))
      .mockResolvedValueOnce(json(stored));
    const body = { severity: 'major', testCaseId: null, description: 'Clipped total' };
    const response = await observe(mutation(body, { 'idempotency-key': IDEM }), ctx);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(stored);
    expect(callOf(fetchMock).url).toMatch(new RegExp(`/uat/${IDEM}$`));
    expect(callOf(fetchMock).init.method ?? 'GET').toBe('GET');
  });

  it('confirms the observation was saved when the session reload fails', async () => {
    const body = { severity: 'major', testCaseId: null, description: 'Clipped total' };
    fetchMock
      .mockResolvedValueOnce(
        json({ description: body.description, severity: body.severity, id: ID, status: 'open' }),
      )
      .mockRejectedValueOnce(new Error('Session unavailable'));
    const response = await observe(mutation(body, { 'idempotency-key': IDEM }), ctx);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(callOf(fetchMock).url).toMatch(new RegExp(`/uat/${IDEM}$`));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ saved: true, session: null });
  });

  it.each([400, 409, 422])('returns the sign-off refusal on %i', async (status) => {
    const message = 'A signed document is required before accepting this package.';
    fetchMock.mockResolvedValueOnce(json({ error: { message } }, status));
    const response = await signOff(mutation({ expectedVersion: 1, decision: 'accept' }), ctx);
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: message });
  });

  it('streams the upload and returns the stored identifiers, name and scan state', async () => {
    const uploadPath = `/v1/portal/projects/${ID}/files/project_shared_document/${ID}/${ID}/versions/${IDEM}/content`;
    fetchMock
      .mockResolvedValueOnce(json({ documentId: ID, versionId: IDEM, uploadPath }))
      .mockResolvedValueOnce(json({ status: 'clean', scannedAt: null, scanSignature: null }));
    const request = new Request(origin, {
      method: 'POST',
      body: 'bytes',
      headers: {
        origin,
        'x-file-name': 'delivery%20receipt.pdf',
        'content-length': '5',
        'content-type': 'application/pdf',
      },
    });
    const response = await upload(request, {
      params: Promise.resolve({ id: ID, ownerType: 'project_shared_document', ownerId: ID }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      documentId: ID,
      versionId: IDEM,
      filename: 'delivery receipt.pdf',
      status: 'clean',
      scannedAt: null,
    });
    expect(callOf(fetchMock).init.body).toBe(request.body);
  });

  it('reads the scan state of an uploaded file and hides an unknown one', async () => {
    const state = { documentId: IDEM, versionId: ID, status: 'clean', scannedAt: null };
    fetchMock.mockResolvedValueOnce(json(state));
    const response = await uploadStatus(req, ctx);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(state);
    expect(callOf(fetchMock).url).toMatch(new RegExp(`/v1/portal/projects/${ID}/files/${IDEM}$`));
    fetchMock.mockResolvedValueOnce(json({ message: 'Project resource not found' }, 404));
    expect(await (await uploadStatus(req, ctx)).json()).toEqual({ error: 'Not found.' });
    const invalid = { params: Promise.resolve({ id: ID, documentId: 'invalid' }) };
    expect((await uploadStatus(req, invalid)).status).toBe(404);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects disallowed owner types, missing names, empty and oversized uploads before starting a version', async () => {
    const file = (name: string, size: string, ownerType: string) =>
      upload(
        new Request(origin, {
          method: 'POST',
          headers: {
            origin,
            'x-file-name': name,
            'content-length': size,
            'content-type': 'application/pdf',
          },
          body: 'x',
        }),
        { params: Promise.resolve({ id: ID, ownerId: ID, ownerType }) },
      );
    expect((await file('proof.pdf', '1', 'unrelated')).status).toBe(404);
    expect((await file('', '1', 'uat_package')).status).toBe(400);
    expect((await file('proof.pdf', '0', 'uat_package')).status).toBe(422);
    expect((await file('proof.pdf', '26214401', 'uat_package')).status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('project file routes', () => {
  it.each(['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/gif'])(
    'streams %s inline with a single file fetch',
    async (mime) => {
      fetchMock.mockResolvedValueOnce(json(link)).mockResolvedValueOnce(
        new Response('bytes', {
          headers: {
            'content-type': mime,
            'content-disposition': 'attachment; filename="proof"',
            'set-cookie': 'private=1',
          },
        }),
      );
      const res = await preview(req, ctx);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-disposition')).toBe('inline; filename="proof"');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.has('set-cookie')).toBe(false);
      expect(await res.text()).toBe('bytes');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it('refuses inline display of unsupported formats and serves them as attachments for download', async () => {
    const raw = () =>
      new Response('bytes', {
        headers: { 'content-type': 'text/csv', 'content-security-policy': 'sandbox' },
      });
    fetchMock
      .mockResolvedValueOnce(json(link))
      .mockResolvedValueOnce(raw())
      .mockResolvedValueOnce(json(link))
      .mockResolvedValueOnce(raw());
    const refusal = await preview(req, ctx);
    expect(refusal.status).toBe(415);
    expect(refusal.headers.get('content-type')).toMatch(/text\/plain/);
    const attachment = await download(req, ctx);
    expect(attachment.headers.get('content-disposition')).toBe('attachment');
    expect(attachment.headers.get('content-security-policy')).toBe('sandbox');
    expect(await attachment.text()).toBe('bytes');
  });

  it('reports an expired single-use file link separately from a refused lookup', async () => {
    fetchMock.mockResolvedValueOnce(json(link)).mockResolvedValueOnce(json({}, 401));
    const expired = await preview(req, ctx);
    expect(expired.status).toBe(410);
    expect(expired.headers.get('x-document-state')).toBe('expired');
    fetchMock.mockResolvedValueOnce(json({}, 403));
    expect((await download(req, ctx)).status).toBe(404);
  });
});
