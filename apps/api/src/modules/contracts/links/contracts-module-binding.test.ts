import 'reflect-metadata';

import { describe, expect, it } from 'vitest';

import { CONTRACT_SIGNED_HOOK } from '../esign/esign.adapter';
import { ContractsModule } from '../contracts.module';
import { ContractLinksService } from './contract-links.service';

describe('ContractsModule signed-contract hook binding', () => {
  it('B3 provides ContractLinksService as CONTRACT_SIGNED_HOOK', () => {
    const providers = Reflect.getMetadata('providers', ContractsModule) as unknown[];

    expect(providers).toContain(ContractLinksService);
    expect(providers).toContainEqual({
      provide: CONTRACT_SIGNED_HOOK,
      useExisting: ContractLinksService,
    });
  });
});
