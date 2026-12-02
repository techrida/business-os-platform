import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from './api';
import * as client from './api-projects';
import { callOf, ID, IDEM, json, session, stubPortalEnv } from './billing-test-support';

vi.mock('server-only', () => ({}));

const fetchMock = vi.fn<typeof fetch>();
const projectPath = `/v1/portal/projects/${ID}`;
const now = '2026-11-30T12:00:00Z';
const summary = {
  id: ID,
  code: 'P-123',
  name: 'Migration',
  status: 'on_hold',
  plannedStart: null,
  plannedEnd: null,
  progressPct: 50,
  projectManagerName: 'Sam',
};

beforeEach(() => {
  stubPortalEnv();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('portal project contracts', () => {
  it('reads the signed-in customer’s project list and details', async () => {
    fetchMock.mockResolvedValueOnce(json([summary])).mockResolvedValueOnce(json(summary));
    expect(await client.listPortalProjects(session)).toEqual([summary]);
    expect(await client.getPortalProject(session, ID)).toEqual(summary);
    expect(callOf(fetchMock, 0).url).toBe('http://api:3001/v1/portal/projects');
    expect(callOf(fetchMock).url).toBe(`http://api:3001${projectPath}`);
    expect(callOf(fetchMock).init.cache).toBe('no-store');
    expect(callOf(fetchMock).headers.get('authorization')).toBe(`Bearer ${session.accessToken}`);
  });

  it('refuses a surplus API field on a project summary or nested deliverable', async () => {
    fetchMock.mockResolvedValueOnce(json([{ ...summary, extra: true }]));
    await expect(client.listPortalProjects(session)).rejects.toMatchObject({ status: 502 });
    fetchMock.mockResolvedValueOnce(
      json([
        {
          id: ID,
          title: 'Launch',
          status: 'planned',
          dueDate: null,
          requiresCustomerSignOff: true,
          deliverables: [{ id: ID, title: 'Guide', status: 'pending', extra: true }],
        },
      ]),
    );
    await expect(client.listPortalProjectMilestones(session, ID)).rejects.toMatchObject({
      status: 502,
    });
  });

  it('rejects malformed IDs and bodies before calling the API', async () => {
    expect(client.isUuid(ID)).toBe(true);
    expect(client.isUuid('.'.repeat(36))).toBe(false);
    await expect(client.getPortalProject(session, '..')).rejects.toMatchObject({ status: 404 });
    await expect(
      client.postPortalProjectComment(session, ID, { body: 'Hello', extra: true }, IDEM),
    ).rejects.toMatchObject({ status: 400 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('forwards the original idempotency key and the normalized comment body', async () => {
    const comment = {
      id: ID,
      authorName: 'Alex',
      authorKind: 'customer',
      body: 'Hello',
      createdAt: now,
    };
    fetchMock.mockResolvedValueOnce(json(comment, 201));
    expect(await client.postPortalProjectComment(session, ID, { body: ' Hello ' }, IDEM)).toEqual(
      comment,
    );
    const { init, headers, url } = callOf(fetchMock);
    expect(init.method).toBe('POST');
    expect(init.body).toBe(JSON.stringify({ body: 'Hello' }));
    expect(headers.get('idempotency-key')).toBe(IDEM);
    expect(url).toBe(`http://api:3001${projectPath}/comments`);
  });

  it('submits an observation under its session and reads the observation receipt', async () => {
    const observation = {
      id: IDEM,
      severity: 'major',
      description: 'Export is missing',
      status: 'open',
    };
    fetchMock.mockResolvedValueOnce(json(observation, 201));
    expect(
      await client.addPortalUatObservation(
        session,
        ID,
        IDEM,
        {
          severity: 'major',
          description: observation.description,
        },
        IDEM,
      ),
    ).toEqual(observation);
    const { init, headers, url } = callOf(fetchMock);
    expect(url).toBe(`http://api:3001${projectPath}/uat/${IDEM}/observations`);
    expect(JSON.parse(init.body as string)).toEqual({
      severity: 'major',
      description: observation.description,
      documentIds: [],
    });
    expect(headers.get('idempotency-key')).toBe(IDEM);
  });

  it('preserves the expected version on a change decision so the API can refuse stale writes', async () => {
    const body = { expectedVersion: 7, decision: 'approve', signedAddendumDocumentId: ID };
    fetchMock.mockResolvedValueOnce(json({ message: 'The change has been updated.' }, 409));
    await expect(client.decidePortalChangeRequest(session, ID, IDEM, body)).rejects.toMatchObject({
      status: 409,
      body: { message: 'The change has been updated.' },
    });
    const { init, url } = callOf(fetchMock);
    expect(url).toBe(`http://api:3001${projectPath}/change-requests/${IDEM}/decision`);
    expect(JSON.parse(init.body as string)).toEqual(body);
  });

  it('cancels an invitation with a bodyless POST and keeps a refusal readable', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(client.cancelPortalCompanyUserInvite(session, ID)).resolves.toBeUndefined();
    expect(callOf(fetchMock).init.method).toBe('POST');
    expect(callOf(fetchMock).url).toBe(`http://api:3001/v1/portal/users/${ID}/cancel-invite`);

    const message = 'This person has already accepted their invitation.';
    fetchMock.mockResolvedValueOnce(json({ error: { code: 'invite_accepted', message } }, 409));
    const err = await client.cancelPortalCompanyUserInvite(session, ID).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 409 });
    expect(client.extractApiErrorMessage(err, 'Unavailable')).toBe(message);
  });

  it('preserves an upstream refusal and updates a user with PATCH', async () => {
    const message = 'The company must keep an active customer admin';
    fetchMock.mockResolvedValueOnce(json({ error: { message } }, 409));
    const err = await client
      .updatePortalCompanyUser(session, ID, { status: 'disabled' })
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 409 });
    expect(client.extractApiErrorMessage(err, 'Unavailable')).toBe(message);
    expect(callOf(fetchMock).init.method).toBe('PATCH');
    expect(callOf(fetchMock).url).toBe(`http://api:3001/v1/portal/users/${ID}`);
    expect(client.extractApiErrorMessage(new ApiError(422, '', { message }), 'Unavailable')).toBe(
      message,
    );
    expect(
      client.extractApiErrorMessage(
        new ApiError(400, '', { message: '<html>Bad gateway</html>' }),
        'Unavailable',
      ),
    ).toBe('Unavailable');
    expect(client.extractApiErrorMessage(new TypeError('fetch failed'), 'Unavailable')).toBe(
      'Unavailable',
    );
  });
});

describe('streamed project uploads', () => {
  const documentId = '69dd55b5-69c0-4eb6-a48c-04ac1d47f98c';
  const versionId = 'e2492641-e09e-4534-95e6-8ad1942d7341';
  const file = {
    filename: 'receipt.pdf',
    mime: 'application/pdf',
    size: 12,
    body: new ReadableStream<Uint8Array>(),
  };
  const path = `${projectPath}/files/project_shared_document/${ID}`;
  const uploadPath = `${path}/${documentId}/versions/${versionId}/content`;
  const upload = () =>
    client.uploadPortalProjectFile(session, ID, 'project_shared_document', ID, file);

  it.each([null, now])(
    'returns the upload status and scan timestamp (%s) without private receipt fields',
    async (scannedAt) => {
      fetchMock
        .mockResolvedValueOnce(json({ documentId, versionId, uploadPath }))
        .mockResolvedValueOnce(
          json({
            documentId,
            id: versionId,
            status: 'clean',
            scannedAt,
            scanSignature: null,
            uploadedBy: ID,
          }),
        );
      expect(await upload()).toEqual({ documentId, versionId, status: 'clean', scannedAt });
      expect(callOf(fetchMock, 0).url).toBe(`http://api:3001${path}`);
      expect(JSON.parse(callOf(fetchMock, 0).init.body as string)).toEqual({
        filename: file.filename,
        declaredMime: file.mime,
        sizeBytes: file.size,
      });
      expect(callOf(fetchMock).url).toBe(`http://api:3001${uploadPath}`);
      expect(callOf(fetchMock).init).toMatchObject({ method: 'PUT', duplex: 'half' });
      expect(callOf(fetchMock).init.body).toBe(file.body);
      expect(callOf(fetchMock).headers.get('content-type')).toBe(file.mime);
      expect(callOf(fetchMock).headers.get('content-length')).toBe('12');
    },
  );

  it.each(['https://outside.example/upload', uploadPath.replace(ID, IDEM)])(
    'rejects a mismatched destination before sending bytes',
    async (wrongPath) => {
      fetchMock.mockResolvedValueOnce(json({ documentId, versionId, uploadPath: wrongPath }));
      await expect(upload()).rejects.toMatchObject({ status: 502 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it('refuses a receipt without scan information', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ documentId, versionId, uploadPath }))
      .mockResolvedValueOnce(json({ status: 'clean' }));
    await expect(upload()).rejects.toMatchObject({ status: 502 });
  });
});
