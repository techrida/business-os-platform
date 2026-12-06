// Warehouses and their locations (unit S21): list, add, change, make default and retire warehouses; add, rename,
// retire and restore storage locations. Rows are retired, never deleted.
import type {
  CreateWarehouseBody,
  CreateWarehouseLocationBody,
  ListWarehousesQuery,
  UpdateWarehouseBody,
  UpdateWarehouseLocationBody,
  WarehouseLocationView,
  WarehouseVersionBody,
  WarehouseView,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { WarehousesCaller } from './warehouses.caller';

@Injectable()
export class WarehousesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: WarehousesCaller,
    private readonly audit: AuditService,
  ) {}

  list(_query: ListWarehousesQuery): Promise<WarehouseView[]> {
    throw new Error('not implemented');
  }

  get(_id: string): Promise<WarehouseView> {
    throw new Error('not implemented');
  }

  create(_body: CreateWarehouseBody, _key: string): Promise<WarehouseView> {
    throw new Error('not implemented');
  }

  update(_id: string, _body: UpdateWarehouseBody, _key: string): Promise<WarehouseView> {
    throw new Error('not implemented');
  }

  retire(_id: string, _body: WarehouseVersionBody, _key: string): Promise<WarehouseView> {
    throw new Error('not implemented');
  }

  listLocations(_id: string): Promise<WarehouseLocationView[]> {
    throw new Error('not implemented');
  }

  createLocation(
    _id: string,
    _body: CreateWarehouseLocationBody,
    _key: string,
  ): Promise<WarehouseLocationView> {
    throw new Error('not implemented');
  }

  updateLocation(
    _id: string,
    _locationId: string,
    _body: UpdateWarehouseLocationBody,
    _key: string,
  ): Promise<WarehouseLocationView> {
    throw new Error('not implemented');
  }
}
