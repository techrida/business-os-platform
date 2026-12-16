import type { CloseCheck } from '../../gl/periods/close-check.registry';

export function vatReturnCloseCheck(): CloseCheck {
  return {
    key: 'vat_return_prepared',
    run: () => Promise.reject(new Error('not implemented')),
  };
}
