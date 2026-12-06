// Database refusals of the structure tables (P7 unit H03), as the 4xx answers of the routes.
import { BadRequestException, ConflictException } from '@nestjs/common';

/** The SQLSTATE and constraint under a driver or Drizzle wrapper (copy of master-data.service.ts:124-131). */
export function pgError(error: unknown): { code?: string; constraint?: string } {
  void error;
  throw new Error('not implemented');
}

/** Re-throws a database refusal of this unit's tables as its 4xx; any other error unchanged. */
export function mapStructureDbError(error: unknown): never {
  void error;
  void BadRequestException;
  void ConflictException;
  throw new Error('not implemented');
}
