import type { QuotationDetail, QuotationVersionDto } from '@bos/contracts';
export function pickRevisions(_detail:QuotationDetail,_from:string|undefined,_to:string|undefined):{from:QuotationVersionDto;to:QuotationVersionDto}|null { throw new Error('not implemented'); }
export default async function CompareRevisionsPage(_props:{params:Promise<{id:string}>;searchParams?:Promise<{from?:string|string[];to?:string|string[]}>}) { return null; }
