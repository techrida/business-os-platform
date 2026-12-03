import type { SupplyType } from '@bos/contracts';

export function supplyLabel(type?: SupplyType | null): string {
  if (!type) return '';
  const labels = { goods: 'Goods', service: 'Services', mixed: 'Goods and services' };
  return `<small>${labels[type]}</small>`;
}
