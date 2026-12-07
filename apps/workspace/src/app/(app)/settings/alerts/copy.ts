// The fixed sentences of Settings > Alerts. A plain module, so the page, the form and the Server Actions share them.
export const ALERTS_PATH = '/settings/alerts';
export const ALERTS_TITLE = 'Alerts';
export const ALERTS_DESCRIPTION =
  'Where problems with the server are reported. Alerts go to one Discord channel through its webhook.';
export const WEBHOOK_LABEL = 'Discord webhook';
export const WEBHOOK_STORED = 'A webhook is saved. Enter a new one to replace it.';
export const WEBHOOK_EMPTY_HINT =
  'Paste the webhook address from the Discord channel: Edit channel > Integrations > Webhooks.';
export const WEBHOOK_REMOVE_LABEL = 'Remove the saved webhook';
export const BOT_NAME_LABEL = 'Bot name';
export const RULES_LEGEND = 'Which alerts are on';
export const SAVE_LABEL = 'Save';
export const SAVED = 'Alert settings saved.';
export const TEST_LABEL = 'Send test alert';
export const TEST_SENT = 'Test alert sent.';
export const TEST_FAILED_TITLE = 'Test alert not sent';
export const TEST_PANEL_TITLE = 'Test alert';
export const TEST_PANEL_TEXT =
  'Sends one message to the saved webhook, so you can see that alerts arrive.';
export const TEST_NEEDS_WEBHOOK = 'Save a webhook first, then send a test alert.';
export const WEBHOOK_FORMAT =
  'Enter the full Discord webhook address. It starts with https:// and has at most 1000 characters.';
export const WEBHOOK_BOTH = 'Enter a new webhook or tick Remove, not both.';
export const BOT_NAME_REQUIRED = 'Enter a bot name.';
export const BOT_NAME_TOO_LONG = 'Use at most 80 characters.';
export const CHECK_FIELDS = 'Check the highlighted fields.';
/** The API's own 403 text when the Founder works in a subsidiary (ALERTS_MAIN_COMPANY in alerts-settings.service.ts). */
export const MAIN_COMPANY_ONLY = 'Change this setting while working in the main company.';
export const TEST_UNREACHABLE = 'Discord could not be reached. Try again in a moment.';
// R-65
export const DESTINATION_LABEL = 'Alerts go to';
export const DESTINATION_SETTINGS = 'The webhook saved on this page.';
export const DESTINATION_ENVIRONMENT =
  'The webhook set on the server (BOS_ALERTS_DISCORD_WEBHOOK_URL). A webhook saved here replaces it.';
export const DESTINATION_NONE = 'Nowhere yet. Save a webhook to receive alerts.';
export const AVATAR_LABEL = 'Bot picture';
export const AVATAR_HINT =
  'The public web address of a picture. Leave empty to use the organisation logo.';
export const AVATAR_FORMAT = 'Enter the full https:// address of a picture, or leave it empty.';
export function botNameShownHint(name: string): string {
  return `Discord shows: ${name}`;
}
