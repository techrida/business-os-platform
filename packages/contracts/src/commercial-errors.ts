// Named error codes of the Commercial lane (P7, names/commercial/api.md section 6). The API's error filter lets a
// code through only with one of its own statuses; on any other status the client sees the plain code of that status.
// `message` is shown when the thrown error carries no message of its own.

/** HTTP statuses a Commercial code may travel with. */
export type CommercialErrorStatus = 400 | 404 | 409 | 422 | 429 | 503;

export const COMMERCIAL_ERROR_CODES = {
  unknown_comment_subject: {
    statuses: [400],
    message: 'Comments cannot be added to this kind of record.',
  },
  mention_not_allowed: {
    statuses: [400],
    message: 'A person you mentioned cannot open this record.',
  },
  invalid_comment_attachment: {
    statuses: [400],
    message: 'An attached file cannot be used on this comment.',
  },
  remove_reason_required: { statuses: [400], message: 'Give a reason for removing this comment.' },
  comment_removed: { statuses: [409], message: 'This comment was removed.' },
  attachment_not_clean: {
    statuses: [422],
    message: 'A file is still being checked or failed the virus scan.',
  },
  report_not_found: { statuses: [404], message: 'Report not found.' },
  invalid_group_by: { statuses: [400], message: 'This report cannot be grouped that way.' },
  search_too_short: { statuses: [400], message: 'Type at least 2 characters to search.' },
  cannot_revoke_current_session: {
    statuses: [409],
    message: 'You cannot end the session you are using. Sign out instead.',
  },
  non_standard_terms_note_required: {
    statuses: [400],
    message: 'Explain the non-standard terms in the note.',
  },
  catalog_item_not_found: { statuses: [400], message: 'The item was not found in the catalogue.' },
  catalog_item_retired: { statuses: [409], message: 'This catalogue item is retired.' },
  same_version: { statuses: [400], message: 'Choose two different revisions to compare.' },
  unknown_merge_field: {
    statuses: [400],
    message: 'The template uses a field that does not exist.',
  },
  template_not_draft: { statuses: [409], message: 'Only a draft template can be changed.' },
  template_not_published: { statuses: [409, 400], message: 'The template is not published.' },
  template_is_default: {
    statuses: [409],
    message: 'Choose another default template before retiring this one.',
  },
  not_a_contract_template: { statuses: [400], message: 'This is not a contract template.' },
  template_type_mismatch: {
    statuses: [400],
    message: 'This template is for another kind of document.',
  },
  contract_exists_for_quotation: {
    statuses: [409],
    message: 'This quotation already has a contract.',
  },
  contract_version_not_editable: {
    statuses: [409],
    message: 'This contract version can no longer be changed.',
  },
  contract_route_missing: { statuses: [409], message: 'Contract approval is not set up yet.' },
  contract_version_live: {
    statuses: [409],
    message: 'A version of this contract is already in progress.',
  },
  contract_not_revisable: { statuses: [409], message: 'This contract cannot be revised now.' },
  contract_not_active: { statuses: [409], message: 'This contract is not active.' },
  contract_pdf_not_ready: {
    statuses: [409],
    message: 'The contract PDF is not ready yet. Try again in a moment.',
  },
  contract_pdf_retry_not_needed: {
    statuses: [409],
    message: 'The contract PDF does not need another try.',
  },
  contract_pdf_unavailable: {
    statuses: [503],
    message: 'The contract PDF cannot be made right now. Try again later.',
  },
  template_preview_unavailable: {
    statuses: [503],
    message: 'The preview cannot be made right now. Try again later.',
  },
  statement_pdf_unavailable: {
    statuses: [503],
    message: 'The statement cannot be made right now. Try again later.',
  },
  signing_switched_off: {
    statuses: [409],
    message: 'Signing requests are switched off for this company.',
  },
  signing_not_ready: {
    statuses: [409],
    message: 'Name the company signatories and confirm a contract template first.',
  },
  invalid_signatory: {
    statuses: [400],
    message: 'A chosen signatory cannot sign contracts for the company.',
  },
  contract_version_not_approved: {
    statuses: [409],
    message: 'Only an approved contract version can be sent for signature.',
  },
  signature_request_open: {
    statuses: [409],
    message: 'A signing request is already open for this contract.',
  },
  signature_request_closed: { statuses: [409], message: 'This signing request is closed.' },
  template_wording_unconfirmed: {
    statuses: [409],
    message: 'The wording of this contract template is not confirmed yet.',
  },
  signer_not_named: { statuses: [409], message: 'Name every signer before sending.' },
  signer_not_portal_user: {
    statuses: [400],
    message: 'The customer signer needs a portal account.',
  },
  document_hash_mismatch: {
    statuses: [409],
    message: 'The contract changed after you opened it. Reload and read it again.',
  },
  not_your_turn: { statuses: [409], message: 'It is not your turn to sign this contract.' },
  invalid_signature_image: {
    statuses: [400],
    message: 'The signature could not be read. Draw it again.',
  },
  invalid_signed_copy_document: {
    statuses: [400],
    message: 'This file cannot be used as the signed copy.',
  },
  signing_code_required: { statuses: [409], message: 'Ask for a signing code first.' },
  signing_code_invalid: { statuses: [409], message: 'The signing code is wrong.' },
  signing_code_expired: {
    statuses: [409],
    message: 'The signing code has expired. Ask for a new one.',
  },
  signing_code_locked: { statuses: [429], message: 'Too many wrong codes. Ask for a new one.' },
  signing_code_too_soon: {
    statuses: [429],
    message: 'Wait a minute before asking for another code.',
  },
  intended_invoice_not_found: {
    statuses: [400],
    message: 'An invoice you named was not found for this customer.',
  },
  sales_order_not_draft: {
    statuses: [409],
    message: 'Only a draft sales order can be changed this way.',
  },
  not_a_recurring_order: { statuses: [409], message: 'This is not a recurring order.' },
  recurrence_total_mismatch: {
    statuses: [400],
    message: 'The billing periods do not add up to the order total.',
  },
  recurrence_required: { statuses: [400], message: 'A recurring order needs its billing periods.' },
  recurrence_ended: { statuses: [409], message: 'This recurring billing has ended.' },
  renewal_not_allowed: { statuses: [409], message: 'This recurring order cannot be renewed now.' },
  billing_rate_overlap: { statuses: [409], message: 'Another rate covers some of these dates.' },
  billing_rate_ended: { statuses: [409], message: 'This rate has already ended.' },
  not_a_project_member: { statuses: [400], message: 'This person is not on the project.' },
  not_a_time_material_order: { statuses: [409], message: 'This order is not billed by time.' },
  time_budget_exceeded: {
    statuses: [409],
    message: 'This would go over the time budget of the order.',
  },
  no_billable_time: { statuses: [409], message: 'There is no time to bill for this period.' },
  time_entry_already_billed: {
    statuses: [409],
    message: 'Some of this time is already on an invoice.',
  },
  as_of_in_future: { statuses: [400], message: 'The date cannot be in the future.' },
  invoice_hold_open: { statuses: [409], message: 'This invoice already has an open hold.' },
  invoice_hold_resolved: { statuses: [409], message: 'This hold is already resolved.' },
  delivery_hold: { statuses: [409], message: 'Delivery is on hold for this order.' },
  disputed_amount_too_high: {
    statuses: [400],
    message: 'The disputed amount is more than the invoice owes.',
  },
  reminders_switched_off: {
    statuses: [409],
    message: 'Payment reminders are switched off for this company.',
  },
  invoice_on_hold: {
    statuses: [409],
    message: 'This invoice is on hold. Give a reason to send a reminder anyway.',
  },
  no_reminder_recipient: {
    statuses: [409],
    message: 'This customer has no billing contact to remind.',
  },
  customer_opted_out: { statuses: [409], message: 'This customer asked not to get reminders.' },
  invalid_period: {
    statuses: [400],
    message: 'From must be on or before To, and the period at most one year.',
  },
  evidence_already_confirmed: { statuses: [409], message: 'This evidence is already confirmed.' },
  project_type_locked: { statuses: [409], message: 'The project type cannot change now.' },
  contact_removed: { statuses: [409], message: 'This contact was removed.' },
  last_primary_contact: {
    statuses: [409],
    message: 'A customer needs a primary contact. Choose another one first.',
  },
  opt_out_reason_required: { statuses: [400], message: 'Give a reason for stopping reminders.' },
  override_amount_mismatch: {
    statuses: [409],
    message: 'The amount changed. Reload and try again.',
  },
  evidence_version_mismatch: {
    statuses: [409],
    message: 'The evidence belongs to another revision.',
  },
  promise_replace_reason_required: {
    statuses: [409],
    message: 'Give a reason for replacing the promise to pay.',
  },
  milestone_not_delivered: { statuses: [409], message: 'This milestone is not delivered yet.' },
} as const satisfies Record<
  string,
  { readonly statuses: readonly CommercialErrorStatus[]; readonly message: string }
>;

export type CommercialErrorCode = keyof typeof COMMERCIAL_ERROR_CODES;

/** True when `code` is one of the Commercial codes above. */
export function isCommercialErrorCode(code: string): code is CommercialErrorCode {
  return Object.hasOwn(COMMERCIAL_ERROR_CODES, code);
}
