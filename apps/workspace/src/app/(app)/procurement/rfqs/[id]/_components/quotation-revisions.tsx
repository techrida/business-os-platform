export interface QuotationRevisionRow {
  id: string;
  revisionNo: number;
  recordedAtText: string;
  totalText: string;
}

export interface QuotationRevisionsProps {
  vendorName: string;
  rows: QuotationRevisionRow[];
}

export function QuotationRevisions(_props: QuotationRevisionsProps): null {
  return null;
}
