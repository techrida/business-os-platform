import type { CompareField, QuotationCompareDto, QuotationVersionDto } from '@bos/contracts';
export type PaymentTermNames = ReadonlyMap<string, string>;
export function compareField(_key: string, _label: string, _from: string | null, _to: string | null): CompareField { throw new Error('not implemented'); }
export function compareVersions(_from: QuotationVersionDto, _to: QuotationVersionDto, _names: PaymentTermNames): QuotationCompareDto { throw new Error('not implemented'); }
