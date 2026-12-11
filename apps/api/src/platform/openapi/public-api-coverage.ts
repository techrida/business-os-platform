import type { PublicApiRoute } from '@bos/contracts';
import type { INestApplicationContext } from '@nestjs/common';

export function findPublicApiGaps(app: INestApplicationContext, routes: readonly PublicApiRoute[]): string[] {
  throw new Error('not implemented');
}
