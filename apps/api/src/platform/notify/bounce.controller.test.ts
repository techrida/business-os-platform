import 'reflect-metadata';

import { generateKeyPairSync, sign as rsaSign } from 'node:crypto';

import {
  BadRequestException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { beforeEach, describe, expect, it } from 'vitest';

import { IS_PUBLIC_KEY } from '../auth/public.decorator';
import { findUnmarkedRoutes } from '../authz/route-policy.check';
import { AppConfig, parseRsaPublicKey } from '../config/config';
import { BounceController, SIGNATURE_256_HEADER, SIGNATURE_HEADER } from './bounce.controller';
import {
  BounceService,
  BounceStore,
  type BounceMark,
  verifyPostalSignature,
} from './bounce.service';
import { type PostalClaim, PostalReplayGuard } from './postal-replay.guard';

// Postal signs each webhook body with its server's RSA key: X-Postal-Signature is base64 RSA-SHA1 (legacy) and
// X-Postal-Signature-256 base64 RSA-SHA256 (postalserver/postal lib/postal/http.rb and lib/postal/signer.rb).
const postal = generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PUBLIC_PEM = postal.publicKey.export({ type: 'spki', format: 'pem' }).toString();
/** What Postal shows: the PEM body on one line (the `p=` of its DKIM-style record). */
const PUBLIC_B64 = PUBLIC_PEM.replace(/-+[A-Z ]+-+/g, '').replace(/\s+/g, '');

class FakeBounceStore extends BounceStore {
  marks: BounceMark[] = [];
  /** Message ids this fake "knows", as the outbox would after a send. */
  known = new Set(['abc123@mail.example.com']);

  markBounced(mark: BounceMark): Promise<number> {
    this.marks.push(mark);
    return Promise.resolve(this.known.has(mark.messageId) ? 1 : 0);
  }
}

const sign1 = (rawBody: Buffer, key = postal.privateKey): string =>
  rsaSign('sha1', rawBody, key).toString('base64');
const sign256 = (rawBody: Buffer, key = postal.privateKey): string =>
  rsaSign('sha256', rawBody, key).toString('base64');

/** A request as Postal sends it: both signature headers over the raw body, unless overridden (null = absent). */
function request(payload: unknown, over: { sha1?: string | null; sha256?: string | null } = {}) {
  const rawBody = Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload));
  const headers: Record<string, string> = {};
  const sha1 = over.sha1 === undefined ? sign1(rawBody) : over.sha1;
  const sha256 = over.sha256 === undefined ? sign256(rawBody) : over.sha256;
  if (sha1 !== null) headers[SIGNATURE_HEADER] = sha1;
  if (sha256 !== null) headers[SIGNATURE_256_HEADER] = sha256;
  return { headers, rawBody };
}
type Req = Parameters<BounceController['postal']>[0];

const bounced = (over: Record<string, unknown> = {}) => ({
  event: 'MessageBounced',
  uuid: 'evt-1',
  payload: {
    original_message: {
      id: 41,
      message_id: 'abc123@mail.example.com',
      to: 'someone@customer.example',
      subject: 'Quotation QT-1 is ready for you',
    },
    bounce: {
      id: 42,
      message_id: 'bounce-1@postal.example',
      from: 'mailer-daemon@customer.example',
    },
  },
  ...over,
});

const deliveryFailed = (status: string) => ({
  event: 'MessageDeliveryFailed',
  uuid: 'evt-2',
  payload: {
    message: { id: 43, message_id: '<abc123@mail.example.com>', to: 'someone@customer.example' },
    status,
    details: '550 5.1.1 someone@customer.example does not exist',
    output: 'smtp said no for someone@customer.example',
  },
});

let store: FakeBounceStore;
const controller = (publicKey: string | null = PUBLIC_PEM) =>
  new BounceController(
    { POSTAL_WEBHOOK_PUBLIC_KEY: publicKey ?? undefined } as unknown as AppConfig,
    new BounceService(store),
  );
const call = (c: BounceController, req: ReturnType<typeof request>) =>
  c.postal(req as unknown as Req);

beforeEach(() => {
  store = new FakeBounceStore();
});

describe('POST /v1/hooks/postal: Postal signature (deny by default)', () => {
  it('refuses every call when no public key is configured, even one Postal signed', async () => {
    await expect(call(controller(null), request(bounced()))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(store.marks).toEqual([]);
  });

  it('accepts a body Postal signed, with the key as PEM or as the base64 Postal shows', async () => {
    for (const key of [PUBLIC_PEM, PUBLIC_B64]) {
      store.marks = [];
      await call(controller(key), request(bounced()));
      expect(store.marks).toHaveLength(1);
    }
  });

  it('accepts RSA-SHA256 alone, and the legacy RSA-SHA1 header when the SHA-256 one is absent', async () => {
    await call(controller(), request(bounced(), { sha1: null }));
    await call(controller(), request(bounced(), { sha256: null }));
    expect(store.marks).toHaveLength(2);
  });

  it('401s on a tampered body and records nothing', async () => {
    const req = request(bounced());
    const tampered = {
      headers: req.headers,
      rawBody: Buffer.from(req.rawBody.toString('utf8').replace('abc123', 'abc124')),
    };
    await expect(call(controller(), tampered)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(store.marks).toEqual([]);
  });

  it.each([
    ['no headers', () => ({ sha1: null, sha256: null })],
    ['empty headers', () => ({ sha1: '', sha256: '' })],
    [
      'signatures by another key',
      () => {
        const body = Buffer.from(JSON.stringify(bounced()));
        return { sha1: sign1(body, other.privateKey), sha256: sign256(body, other.privateKey) };
      },
    ],
    ['a hex HMAC in the header', () => ({ sha1: 'ab'.repeat(32), sha256: null })],
    ['non-base64 garbage', () => ({ sha1: '%%%', sha256: '!!' })],
    [
      'a bad SHA-256 signature next to a good SHA-1 one (no downgrade)',
      () => ({ sha256: sign256(Buffer.from('{}')) }),
    ],
  ])('401s with %s and records nothing', async (_name, over) => {
    await expect(call(controller(), request(bounced(), over()))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(store.marks).toEqual([]);
  });

  it('401s when the raw body is missing', async () => {
    const body = Buffer.from('{}');
    const req = { headers: { [SIGNATURE_256_HEADER]: sign256(body) }, rawBody: undefined };
    await expect(controller().postal(req as unknown as Req)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('verifyPostalSignature never throws on odd input', () => {
    const body = Buffer.from('x');
    const key = parseRsaPublicKey(PUBLIC_PEM);
    if (key === undefined) throw new Error('test key did not parse');
    expect(verifyPostalSignature(body, {}, key)).toBe(false);
    expect(verifyPostalSignature(body, { sha256: '' }, key)).toBe(false);
    expect(verifyPostalSignature(body, { sha1: '\u0000ÿ' }, key)).toBe(false);
    expect(verifyPostalSignature(body, { sha256: 'QUJD' }, key)).toBe(false);
    expect(verifyPostalSignature(body, { sha256: sign256(body) }, key)).toBe(true);
    expect(verifyPostalSignature(body, { sha1: sign1(body) }, key)).toBe(true);
  });
});

describe('POST /v1/hooks/postal: events', () => {
  it('marks a bounce hard and looks the message up by its id only, never by the payload address', async () => {
    await call(controller(), request(bounced()));
    expect(store.marks).toEqual([{ messageId: 'abc123@mail.example.com', kind: 'hard' }]);
    // The store gets an id and a kind: nothing from the payload that a caller could point at another tenant.
    expect(JSON.stringify(store.marks)).not.toContain('customer.example');
  });

  it('treats a HardFail delivery as hard and strips the angle brackets of the message id', async () => {
    await call(controller(), request(deliveryFailed('HardFail')));
    expect(store.marks).toEqual([{ messageId: 'abc123@mail.example.com', kind: 'hard' }]);
  });

  it('treats a SoftFail delivery as soft', async () => {
    await call(controller(), request(deliveryFailed('SoftFail')));
    expect(store.marks).toEqual([{ messageId: 'abc123@mail.example.com', kind: 'soft' }]);
  });

  it('answers quietly for events it does not act on, and for a message it never sent', async () => {
    await expect(
      call(
        controller(),
        request({ event: 'MessageSent', payload: { message: { message_id: 'x' } } }),
      ),
    ).resolves.toBeUndefined();
    expect(store.marks).toEqual([]);

    await expect(
      call(
        controller(),
        request(bounced({ payload: { original_message: { message_id: 'unknown@elsewhere' } } })),
      ),
    ).resolves.toBeUndefined();
  });

  it('answers 204 (not an error) for an authentic bounce that carries no message id', async () => {
    await expect(
      call(controller(), request({ event: 'MessageBounced', payload: {} })),
    ).resolves.toBeUndefined();
    expect(store.marks).toEqual([]);
  });

  it('400s on a signed body that is not JSON, or has no event name', async () => {
    await expect(call(controller(), request('not json'))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(call(controller(), request({ payload: {} }))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(call(controller(), request([1, 2]))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('lets a store failure surface, so Postal retries the call', async () => {
    store.markBounced = () => Promise.reject(new Error('db down'));
    await expect(call(controller(), request(bounced()))).rejects.toThrow('db down');
  });
});

describe('POST /v1/hooks/postal: route policy', () => {
  it('is marked @Public, which is the only way a route skips login', () => {
    const handler = BounceController.prototype.postal;
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBe(true);
  });

  it('passes the boot-time route-policy sweep', async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [BounceController],
      providers: [
        { provide: BounceService, useValue: new BounceService(store) },
        { provide: AppConfig, useValue: {} },
      ],
    }).compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    expect(findUnmarkedRoutes(app)).toEqual([]);
    await app.close();
  });
});

/** The guard's contract in memory: a Set of bodies seen. */
class MemoryReplayGuard extends PostalReplayGuard {
  /** `pending:<token>` or `done`, as the Valkey key holds. */
  marks = new Map<string, string>();
  forgotten = 0;
  private next = 0;

  claim(rawBody: Buffer): Promise<PostalClaim> {
    const key = rawBody.toString('base64');
    const mark = this.marks.get(key);
    if (mark === undefined) {
      const token = `t${(this.next += 1)}`;
      this.marks.set(key, 'pending:' + token);
      return Promise.resolve({ kind: 'first', token });
    }
    return Promise.resolve(mark === 'done' ? { kind: 'done' } : { kind: 'busy' });
  }

  remember(rawBody: Buffer): Promise<void> {
    this.marks.set(rawBody.toString('base64'), 'done');
    return Promise.resolve();
  }

  forget(rawBody: Buffer, token: string): Promise<void> {
    this.forgotten += 1;
    const key = rawBody.toString('base64');
    if (this.marks.get(key) === 'pending:' + token) this.marks.delete(key);
    return Promise.resolve();
  }

  /** A claim lapsing (its process died or is still busy past the TTL). */
  lapse(rawBody: Buffer): void {
    if (this.marks.get(rawBody.toString('base64'))?.startsWith('pending:') === true) {
      this.marks.delete(rawBody.toString('base64'));
    }
  }
}

describe('POST /v1/hooks/postal: replay guard (notifications-email#2)', () => {
  const guarded = (guard: PostalReplayGuard) =>
    new BounceController(
      { POSTAL_WEBHOOK_PUBLIC_KEY: PUBLIC_PEM } as unknown as AppConfig,
      new BounceService(store),
      guard,
    );

  it('B1 a replayed signed body is acted on once', async () => {
    const c = guarded(new MemoryReplayGuard());
    const req = request(bounced());
    await expect(call(c, req)).resolves.toBeUndefined();
    await expect(call(c, req)).resolves.toBeUndefined();
    expect(store.marks).toHaveLength(1);
  });

  it("B2 a store failure forgets the body so Postal's retry is acted on", async () => {
    const guard = new MemoryReplayGuard();
    const c = guarded(guard);
    const req = request(bounced());
    const markBounced = store.markBounced.bind(store);
    store.markBounced = () => Promise.reject(new Error('db down'));
    await expect(call(c, req)).rejects.toThrow('db down');
    expect(guard.forgotten).toBe(1);
    store.markBounced = markBounced;
    await call(c, req);
    expect(store.marks).toHaveLength(1);

    // A signed body that is not JSON is forgotten too.
    const notJson = request('not json');
    await expect(call(c, notJson)).rejects.toBeInstanceOf(BadRequestException);
    expect(guard.forgotten).toBe(2);
  });

  it('B4 a bounce whose process died mid-way is retried, not dropped (L3 review)', async () => {
    const guard = new MemoryReplayGuard();
    const c = guarded(guard);
    const req = request(bounced());
    // A delivery claimed the bytes and its process died before the bounce was recorded.
    await guard.claim(req.rawBody);
    await expect(call(c, req)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(store.marks).toHaveLength(0);
    guard.lapse(req.rawBody);
    await call(c, req);
    expect(store.marks).toHaveLength(1);
    await call(c, req);
    expect(store.marks).toHaveLength(1);
  });

  it('B5 a delivery that outlived its claim and then failed keeps the newer done mark (L3 re-review)', async () => {
    const guard = new MemoryReplayGuard();
    const c = guarded(guard);
    const req = request(bounced());
    const slow = await guard.claim(req.rawBody);
    guard.lapse(req.rawBody);
    await call(c, req); // Postal's retry is handled and marked done.
    expect(store.marks).toHaveLength(1);
    if (slow.kind !== 'first') throw new Error('expected a first claim');
    await guard.forget(req.rawBody, slow.token); // the slow delivery fails late
    await call(c, req);
    expect(store.marks).toHaveLength(1);
  });
});
