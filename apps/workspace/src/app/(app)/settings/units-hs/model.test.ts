import { expect, it } from 'vitest';
import { retirementChange, duplicateMessage } from './model';
it('toggles retirement with the version read and names duplicate codes', () => {
  expect(retirementChange({retired:true,version:4})).toEqual({retired:false,expectedVersion:4});
  expect(retirementChange({retired:false,version:2}).retired).toBe(true);
  expect(duplicateMessage('pcs')).toContain('pcs');
});
