// HTTP routes of contracts (C14). Thin on purpose: ids and bodies are parsed here, every rule is in the services.
// Each route names its permission with @Can; the services then read the contract in the caller's entity and scope,
// so another entity's contract is a 404. Writes need an Idempotency-Key, so a retry changes nothing twice. There are
// no screens yet (C15 builds them).
import {
  type ContractDto,
  type ContractListItem,
  type ContractPdfRetryDto,
  CreateContractBodySchema,
  ListContractsQuerySchema,
  ReviseContractBodySchema,
  type SignedLinkDto,
  SubmitContractVersionBodySchema,
  TerminateContractBodySchema,
  UpdateContractVersionBodySchema,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../platform/authz/decorators';
import { setTotalCount } from '../../platform/list';
import { parseOr400 } from '../approvals/approvals.controller';
import { requireIdempotencyKey } from '../customers/customers.types';
import { ContractDocumentService } from './contract-document.service';
import { ContractDraftingService } from './contract-drafting.service';
import { ContractSubmitService } from './contract-submit.service';
import { ContractsService } from './contracts.service';

@Controller('v1/contracts')
export class ContractsController {
  constructor(
    private readonly contracts: ContractsService,
    private readonly drafting: ContractDraftingService,
    private readonly submitting: ContractSubmitService,
    private readonly documents: ContractDocumentService,
  ) {}

  /** 200 with a bare array of ContractListItem, newest first; X-Total-Count is all matches, not this page. */
  @Get()
  @Can('contract.read')
  async list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ContractListItem[]> {
    const { rows, total } = await this.contracts.list(parseOr400(ListContractsQuerySchema, query));
    setTotalCount(res, total);
    return rows;
  }

  /** 200 with the ContractDto. 404 for a contract outside the caller's entity or scope. */
  @Get(':id')
  @Can('contract.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<ContractDto> {
    return this.contracts.detail(id);
  }

  /**
   * 201 with the ContractDto. 400 without a key or with a bad body, a template that is not published or of another
   * type; 404 for a quotation version, customer or contact out of reach; 409 `quotation_not_accepted`,
   * `contract_exists_for_quotation`.
   */
  @Post()
  @Can('contract.draft')
  create(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<ContractDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.drafting.create(parseOr400(CreateContractBodySchema, body), key);
  }

  /** 200 with the ContractDto. 404; 409 `contract_version_not_editable`, `conflict`; 400 `unknown_merge_field`. */
  @Patch(':id/versions/:vid')
  @Can('contract.draft')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('vid', ParseUUIDPipe) versionId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<ContractDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.drafting.update(
      id,
      versionId,
      parseOr400(UpdateContractVersionBodySchema, body),
      key,
    );
  }

  /** 200 with the ContractDto. 404; 409 `contract_version_not_editable`, `conflict`, `contract_route_missing`. */
  @Post(':id/versions/:vid/submit')
  @HttpCode(200)
  @Can('contract.submit')
  submit(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('vid', ParseUUIDPipe) versionId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<ContractDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.submitting.submit(
      id,
      versionId,
      parseOr400(SubmitContractVersionBodySchema, body),
      key,
    );
  }

  /** 200 with the ContractDto: the first draft discarded and the contract cancelled. 404; 409. */
  @Post(':id/versions/:vid/discard')
  @HttpCode(200)
  @Can('contract.draft')
  discard(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('vid', ParseUUIDPipe) versionId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<ContractDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.drafting.discard(
      id,
      versionId,
      parseOr400(SubmitContractVersionBodySchema, body),
      key,
    );
  }

  /** 201 with the ContractDto and its new draft version. 404; 409 `contract_version_live`, `contract_not_revisable`. */
  @Post(':id/revise')
  @Can('contract.draft')
  revise(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<ContractDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.drafting.revise(id, parseOr400(ReviseContractBodySchema, body), key);
  }

  /** 200 with the ContractDto, now terminated. 404; 409 `contract_not_active`, `conflict`. */
  @Post(':id/terminate')
  @HttpCode(200)
  @Can('contract.terminate')
  terminate(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<ContractDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.contracts.terminate(id, parseOr400(TerminateContractBodySchema, body), key);
  }

  /**
   * 200 with a SignedLinkDto to the rendered PDF (section 15 choice 1: a link, not bytes). 404; 409
   * `contract_pdf_not_ready` while it is being prepared; 503 `contract_pdf_unavailable` when it was given up or its
   * file is not available.
   */
  @Get(':id/versions/:vid/pdf')
  @Can('contract.read')
  pdf(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('vid', ParseUUIDPipe) versionId: string,
  ): Promise<SignedLinkDto> {
    return this.documents.link(id, versionId);
  }

  /** 202 with `{ state: 'queued' }`: a given-up render is back in the queue. 404; 409 `contract_pdf_retry_not_needed`. */
  @Post(':id/versions/:vid/pdf/retry')
  @HttpCode(202)
  @Can('contract.draft')
  retryPdf(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('vid', ParseUUIDPipe) versionId: string,
  ): Promise<ContractPdfRetryDto> {
    return this.documents.retry(id, versionId);
  }
}
