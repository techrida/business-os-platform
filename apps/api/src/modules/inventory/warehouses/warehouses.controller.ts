// HTTP routes of warehouses and their locations (unit S21). Thin: parsing here, the rules in WarehousesService.
// Reads need inventory.stock.read; writes need inventory.warehouse.manage.
import {
  CreateWarehouseBodySchema,
  CreateWarehouseLocationBodySchema,
  ListWarehousesQuerySchema,
  UpdateWarehouseBodySchema,
  UpdateWarehouseLocationBodySchema,
  WarehouseVersionBodySchema,
  type WarehouseLocationView,
  type WarehouseView,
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

import { Can } from '../../../platform/authz/decorators';
import { setTotalCount } from '../../../platform/list';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { WarehousesService } from './warehouses.service';

@Controller('v1/inventory/warehouses')
export class WarehousesController {
  constructor(private readonly warehouses: WarehousesService) {}

  /** 200 with every warehouse of the acting entity, the default first; X-Total-Count is the row count. */
  @Get()
  @Can('inventory.stock.read')
  async list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<WarehouseView[]> {
    const rows = await this.warehouses.list(parseOr400(ListWarehousesQuerySchema, query));
    setTotalCount(res, rows.length);
    return rows;
  }

  /** 200 with the warehouse and its locations. 404 unknown id or another entity's. */
  @Get(':id')
  @Can('inventory.stock.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<WarehouseView> {
    return this.warehouses.get(id);
  }

  /** 201 with the new warehouse and its three locations. 409 code already used in the entity. */
  @Post()
  @HttpCode(201)
  @Can('inventory.warehouse.manage')
  create(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<WarehouseView> {
    const body = parseOr400(CreateWarehouseBodySchema, raw);
    return this.warehouses.create(body, requireIdempotencyKey(key));
  }

  /** 200 with the changed warehouse. 409 stale version or a retired warehouse. */
  @Patch(':id')
  @Can('inventory.warehouse.manage')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<WarehouseView> {
    const body = parseOr400(UpdateWarehouseBodySchema, raw);
    return this.warehouses.update(id, body, requireIdempotencyKey(key));
  }

  /** 200 with the retired warehouse. 409 the default warehouse, already retired, or a stale version. */
  @Post(':id/retire')
  @HttpCode(200)
  @Can('inventory.warehouse.manage')
  retire(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<WarehouseView> {
    const body = parseOr400(WarehouseVersionBodySchema, raw);
    return this.warehouses.retire(id, body, requireIdempotencyKey(key));
  }

  /** 200 with the warehouse's locations in display order. */
  @Get(':id/locations')
  @Can('inventory.stock.read')
  listLocations(@Param('id', ParseUUIDPipe) id: string): Promise<WarehouseLocationView[]> {
    return this.warehouses.listLocations(id);
  }

  /** 201 with the new storage location. 409 code already used in the warehouse, or a retired warehouse. */
  @Post(':id/locations')
  @HttpCode(201)
  @Can('inventory.warehouse.manage')
  createLocation(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<WarehouseLocationView> {
    const body = parseOr400(CreateWarehouseLocationBodySchema, raw);
    return this.warehouses.createLocation(id, body, requireIdempotencyKey(key));
  }

  /** 200 with the changed location. 409 stale version, or a status change the rules refuse. */
  @Patch(':id/locations/:locationId')
  @Can('inventory.warehouse.manage')
  updateLocation(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('locationId', ParseUUIDPipe) locationId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<WarehouseLocationView> {
    const body = parseOr400(UpdateWarehouseLocationBodySchema, raw);
    return this.warehouses.updateLocation(id, locationId, body, requireIdempotencyKey(key));
  }
}
