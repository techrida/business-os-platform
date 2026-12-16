export const KIND_COUNTRY_DETAIL_EXAMPLE = {
  action: 'vendor.kind_country_changed',
  before: { kind: 'local', country: 'NP', pan: '123' },
  after: { kind: 'foreign', country: 'US' },
  expected: 'Kind: local to foreign; Country: NP to US',
} as const;

export const ACTIVITY_LABEL_FALLBACK_EXAMPLE = {
  action: 'procurement.po.amendment_approved',
  expected: 'Amendment approved',
} as const;
