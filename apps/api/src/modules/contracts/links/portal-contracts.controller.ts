import {
  type PortalContractDto,
  type PortalContractListItem,
  type SignedLinkDto,
  PortalListQuerySchema,
} from '@bos/contracts';
import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../../platform/authz/decorators';
import { setTotalCount } from '../../../platform/list';
import { parseOr400 } from '../../approvals/approvals.controller';
import { PortalContractsService } from './portal-contracts.service';

@Controller('v1/portal/contracts')
export class PortalContractsController {
  constructor(private readonly contracts: PortalContractsService) {}

  @Get()
  @Can('portal.contract.read')
  async list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PortalContractListItem[]> {
    const { rows, total } = await this.contracts.list(parseOr400(PortalListQuerySchema, query));
    setTotalCount(res, total);
    return rows;
  }

  @Get(':id')
  @Can('portal.contract.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<PortalContractDto> {
    return this.contracts.get(id);
  }

  @Post(':id/viewed')
  @HttpCode(204)
  @Can('portal.contract.read')
  async viewed(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.contracts.recordViewed(id);
  }

  @Get(':id/pdf')
  @Can('portal.contract.read')
  pdf(@Param('id', ParseUUIDPipe) id: string): Promise<SignedLinkDto> {
    return this.contracts.pdfLink(id);
  }
}
