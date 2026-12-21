// Proves a delivered outbox email can be traced by Message-ID through Mailpit, Postal's signed webhook,
// and the email-delivery log.
import { generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { startApp, type TestApp } from './support/app';
import {
  createIsolatedStaffOrg,
  seedApprovalsWorld,
  type ApprovalsWorld,
} from './support/fixtures';
import { mailpit, type Mailpit } from './support/mailpit';
import { startWorker, type TestWorker } from './support/worker';

const e2e = inject('e2e');
const RECIPIENT_DOMAIN = 'example.test';

interface OutboxState {
  status: string;
  last_error: string | null;
  message_id: string | null;
}

let t: TestApp;
let worker: TestWorker;
let world: ApprovalsWorld;
let isolated: Awaited<ReturnType<typeof createIsolatedStaffOrg>>;
let pool: Pool;
let mail: Mailpit;
let postalPrivateKey: KeyObject;

beforeAll(async () => {
  isolated = await createIsolatedStaffOrg(e2e);
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-bounce');
  pool = new Pool({ connectionString: e2e.databaseUrl, max: 2 });
  mail = mailpit(e2e.mailpitApiUrl);

  const postal = generateKeyPairSync('rsa', { modulusLength: 2048 });
  postalPrivateKey = postal.privateKey;
  Object.assign(process.env, {
    SMTP_URL: e2e.mailpitSmtpUrl,
    MAIL_FROM: 'Business OS e2e <noreply@e2e-bounce.test>',
    POSTAL_WEBHOOK_PUBLIC_KEY: postal.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  });

  t = await startApp();
  worker = await startWorker();
}, 120_000);

afterAll(async () => {
  await worker?.close();
  await t?.close();
  await pool?.end();
  await world?.close();
});

async function insertOutbox(toEmail: string, nextAttemptAt: Date): Promise<string> {
  const id = randomUUID();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('bos.tenant_id', $1, true)", [isolated.tenantId]);
    await client.query(
      `INSERT INTO app.outbox (
         id, tenant_id, organization_id, kind, template, to_email, subject, body_text,
         dedupe_key, status, next_attempt_at
       ) VALUES ($1, $2, $3, 'email', 'approval.pending', $4, 'Bounce e2e', 'Bounce body', $5, 'pending', $6)`,
      [id, isolated.tenantId, isolated.staff.organizationId, toEmail, randomUUID(), nextAttemptAt],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return id;
}

async function outboxState(id: string): Promise<OutboxState> {
  const { rows } = await world.pool.query<OutboxState>(
    'SELECT status, last_error, message_id FROM app.outbox WHERE id = $1',
    [id],
  );
  const row = rows[0];
  if (row === undefined) throw new Error(`no outbox row ${id}`);
  return row;
}

async function waitForSent(id: string): Promise<OutboxState> {
  const deadline = Date.now() + 10_000;
  let row = await outboxState(id);
  while (row.status !== 'sent' && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    row = await outboxState(id);
  }
  if (row.status !== 'sent') throw new Error(`outbox row ${id} did not reach sent`);
  return row;
}

function bounceBody(messageId: string): string {
  return JSON.stringify({
    event: 'MessageBounced',
    payload: { original_message: { message_id: `<${messageId}>` } },
  });
}

function signatureFor(body: string, key: KeyObject): string {
  return sign('sha256', Buffer.from(body, 'utf8'), key).toString('base64');
}

async function postBounce(body: string, key: KeyObject) {
  return t
    .http()
    .post('/v1/hooks/postal')
    .set('content-type', 'application/json')
    .set('x-postal-signature-256', signatureFor(body, key))
    .send(body);
}

async function sentMessageId(toEmail: string): Promise<string> {
  const message = await mail.waitFor(
    (candidate) =>
      candidate.To.some((to) => to.Address.toLowerCase() === toEmail.toLowerCase()) &&
      candidate.Subject === 'Bounce e2e',
    `Bounce e2e to ${toEmail}`,
  );
  return mail.messageIdOf(message.ID);
}

describe('Postal bounce end to end', () => {
  it('E1 a drained email that bounces is marked, stops the next one, and shows as bounced', async () => {
    const toEmail = `bounce-${randomUUID()}@${RECIPIENT_DOMAIN}`;
    const first = await insertOutbox(toEmail, new Date(Date.now() - 1_000));
    const second = await insertOutbox(toEmail, new Date(Date.now() + 60 * 60_000));

    const messageId = await sentMessageId(toEmail);
    const firstAfterSend = await waitForSent(first);
    expect(messageId).toBe(`${first}.0@e2e-bounce.test`);
    expect(firstAfterSend.message_id).toBe(messageId);

    const body = bounceBody(messageId);
    const response = await postBounce(body, postalPrivateKey);
    expect(response.status).toBe(204);

    expect(await outboxState(first)).toMatchObject({
      status: 'sent',
      last_error: 'bounced (hard)',
      message_id: messageId,
    });
    expect(await outboxState(second)).toMatchObject({
      status: 'dead',
      last_error: 'recipient bounced',
    });

    const founder = world.personas.founder;
    const token = await t.token(isolated.staff, {
      userId: founder.sub,
      roles: founder.tokenRoles,
    });
    const deliveries = await t
      .http()
      .get('/v1/admin/email-deliveries?filter=all')
      .set('authorization', `Bearer ${token}`);
    expect(deliveries.status).toBe(200);
    const items = deliveries.body as {
      items: { id: string; state: string; canResend: boolean }[];
    };
    expect(items.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: first, state: 'bounced', canResend: true }),
      ]),
    );
  });

  it('E2 a report with a wrong signature answers 401 and changes nothing', async () => {
    const toEmail = `bounce-wrong-signature-${randomUUID()}@${RECIPIENT_DOMAIN}`;
    const rowId = await insertOutbox(toEmail, new Date(Date.now() - 1_000));
    const messageId = await sentMessageId(toEmail);
    const sent = await waitForSent(rowId);
    expect(sent.message_id).toBe(messageId);

    const otherKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    const response = await postBounce(bounceBody(messageId), otherKey);
    expect(response.status).toBe(401);
    expect(await outboxState(rowId)).toMatchObject({ status: 'sent', last_error: null });
  });
});
