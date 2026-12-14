import {
  type ContractDto,
  type SignatureRequestDto,
  type SignerCandidatesDto,
  type SignedLinkDto,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';

import type { AuthenticatedRequest } from '../../../platform/auth/claims';
import { JwtVerifier } from '../../../platform/auth/jwt-verifier';
import {
  assertRecentIdToken,
  DEFAULT_STEP_UP_MAX_AGE_SECONDS,
  ID_TOKEN_HEADER,
  STEP_UP_MAX_AGE_SECONDS,
} from '../../../platform/auth/step-up';
import { Can } from '../../../platform/authz/decorators';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { SignatureRequestsService } from './signature-requests.service';

@Controller('v1')
export class SignatureRequestsController {
  constructor(
    private readonly requests: SignatureRequestsService,
    private readonly verifier: JwtVerifier,
    @Inject(STEP_UP_MAX_AGE_SECONDS)
    private readonly stepUpMaxAge: number = DEFAULT_STEP_UP_MAX_AGE_SECONDS,
  ) {}

  @Post('contracts/:id/versions/:vid/signature-requests')
  @HttpCode(201)
  @Can('contract.send')
  send(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('vid', ParseUUIDPipe) vid: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
  ): Promise<SignatureRequestDto> {
    return this.requests.send(id, vid, body, requireIdempotencyKey(key));
  }

  @Post('contract-signature-requests/:rid/void')
  @HttpCode(200)
  @Can('contract.send')
  voidRequest(
    @Param('rid', ParseUUIDPipe) rid: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
  ): Promise<SignatureRequestDto> {
    return this.requests.voidRequest(rid, body, requireIdempotencyKey(key));
  }

  @Post('contract-signature-requests/:rid/remind')
  @HttpCode(204)
  @Can('contract.send')
  remind(
    @Param('rid', ParseUUIDPipe) rid: string,
    @Headers('idempotency-key') key: string | undefined,
  ): Promise<void> {
    return this.requests.remind(rid, requireIdempotencyKey(key));
  }

  @Post('contract-signature-requests/:rid/countersign')
  @HttpCode(200)
  @Can('contract.sign')
  async countersign(
    @Param('rid', ParseUUIDPipe) rid: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken?: string,
  ): Promise<SignatureRequestDto> {
    await assertRecentIdToken(
      this.verifier,
      idToken,
      req.auth?.userId,
      Math.floor(Date.now() / 1000),
      this.stepUpMaxAge,
    );
    const payload = await this.verifier.verifyIdToken(idToken as string, req.auth?.userId ?? '');
    const authTime =
      typeof payload.auth_time === 'number' ? new Date(payload.auth_time * 1000) : null;
    return this.requests.countersign(rid, body, requireIdempotencyKey(key), authTime);
  }

  @Post('contracts/:id/versions/:vid/signed-copy')
  @HttpCode(200)
  @Can('contract.sign')
  recordSignedCopy(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('vid', ParseUUIDPipe) vid: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
  ): Promise<ContractDto> {
    return this.requests.recordSignedCopy(id, vid, body, requireIdempotencyKey(key));
  }

  @Get('contracts/:id/versions/:vid/signed-copy')
  @Can('contract.read')
  signedCopy(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('vid', ParseUUIDPipe) vid: string,
  ): Promise<SignedLinkDto> {
    return this.requests.signedCopyLink(id, vid);
  }

  @Get('contracts/:id/signer-candidates')
  @Can('contract.send')
  signerCandidates(@Param('id', ParseUUIDPipe) id: string): Promise<SignerCandidatesDto> {
    return this.requests.signerCandidates(id);
  }
}
