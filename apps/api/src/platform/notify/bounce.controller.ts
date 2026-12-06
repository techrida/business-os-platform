// POST /v1/hooks/postal: the receiving end of Postal's bounce webhook.
// Serves the Reliability NFR (a bounced address is marked, not retried forever) and the Security NFR
// ("no unauthenticated write path"). It is @Public because Postal holds no user token, so Postal's own RSA
// signature is its authentication: no public key configured, or no valid signature, answers 401.
// Same shape as the ZITADEL hook (users/hooks.controller.ts), and it needs the raw bytes the same way
// (main.ts turns on rawBody).
//
// Authentic events we do not act on answer 204 too, so Postal does not retry them. A store failure is
// NOT swallowed: the 500 makes Postal retry, and marking a bounce twice is harmless.
import {
  BadRequestException,
  Controller,
  HttpCode,
  Inject,
  Optional,
  Post,
  type RawBodyRequest,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { KeyObject } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { ZodError } from 'zod';

import { Public } from '../auth/public.decorator';
import { AppConfig, parseRsaPublicKey } from '../config/config';
import { BounceService, verifyPostalSignature } from './bounce.service';
import { PostalReplayGuard } from './postal-replay.guard';

/** Postal's legacy header: base64 RSA-SHA1 of the raw body (see verifyPostalSignature). */
export const SIGNATURE_HEADER = 'x-postal-signature';
/** Postal's current header: base64 RSA-SHA256 of the raw body. */
export const SIGNATURE_256_HEADER = 'x-postal-signature-256';

type HookRequest = RawBodyRequest<IncomingMessage & { body?: unknown }>;

@Controller('v1/hooks')
export class BounceController {
  /** Parsed once; config validation has already refused a key that does not parse. */
  private readonly publicKey: KeyObject | undefined;

  constructor(
    config: AppConfig,
    private readonly bounces: BounceService,
    /** Optional so tests that build the controller by hand keep compiling; the HTTP module provides it. */
    @Optional()
    @Inject(PostalReplayGuard)
    private readonly replay: PostalReplayGuard | null = null,
  ) {
    const raw = config.POSTAL_WEBHOOK_PUBLIC_KEY;
    this.publicKey = raw === undefined ? undefined : parseRsaPublicKey(raw);
  }

  @Public()
  @Post('postal')
  @HttpCode(204)
  async postal(@Req() req: HookRequest): Promise<void> {
    const header = (name: string): string | undefined => {
      const value = req.headers[name];
      return typeof value === 'string' ? value : undefined;
    };
    // Fail closed: no public key configured means no request can be authentic.
    if (
      !this.publicKey ||
      !req.rawBody ||
      !verifyPostalSignature(
        req.rawBody,
        { sha256: header(SIGNATURE_256_HEADER), sha1: header(SIGNATURE_HEADER) },
        this.publicKey,
      )
    ) {
      throw new UnauthorizedException('Invalid webhook signature');
    }

    // The same signed bytes again: handled already answers 204 and does nothing; still being handled (or a process
    // died mid-bounce) answers 503, so Postal retries once the claim lapses.
    const claim = this.replay === null ? null : await this.replay.claim(req.rawBody);
    if (claim?.kind === 'done') return;
    if (claim?.kind === 'busy') throw new ServiceUnavailableException('Webhook is being handled');
    const rawBody = req.rawBody;
    const release = async () => {
      if (claim?.kind === 'first') await this.replay?.forget(rawBody, claim.token);
    };

    let body: unknown;
    try {
      body = JSON.parse(req.rawBody.toString('utf8'));
    } catch {
      await release();
      throw new BadRequestException('Webhook body is not JSON');
    }
    try {
      await this.bounces.handle(body);
    } catch (error) {
      // Not acted on: forget the bytes, so Postal's retry is.
      await release();
      // Field names only: the body is attacker-shaped until the signature check above, and Postal's
      // payload carries addresses we never echo.
      if (error instanceof ZodError) throw new BadRequestException('Webhook body is not an event');
      throw error;
    }
    await this.replay?.remember(req.rawBody);
  }
}
