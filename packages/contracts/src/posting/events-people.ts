// The events the People lane posts to Finance (P7 rulings 1 and 21; plan names/people/api.md section 17).
// Declared by H01, emitted by H15 and H16. F01 types this array against PostingEventType and exports it from
// posting/index.ts; until then it is plain data with no import.
export const PEOPLE_POSTING_EVENTS = [
  {
    eventType: 'people.expense_claim.approved',
    owner: 'people',
    sourceTypes: ['expense_claim'],
    components: [
      {
        key: 'expense',
        meaning:
          'One reimbursable claim line, in NPR, charged to the expense account of its category',
        required: true,
      },
      {
        key: 'advance_applied',
        meaning: 'The part of the claim settled against a travel advance, in NPR',
        required: false,
      },
    ],
  },
  {
    eventType: 'people.advance.written_off',
    owner: 'people',
    sourceTypes: ['advance_ledger_entry'],
    components: [
      {
        key: 'advance_written_off',
        meaning: 'The outstanding advance amount written off, in NPR',
        required: true,
      },
    ],
  },
] as const;
export const PEOPLE_EXPENSE_CLAIM_APPROVED = 'people.expense_claim.approved' as const;
export const PEOPLE_ADVANCE_WRITTEN_OFF = 'people.advance.written_off' as const;
