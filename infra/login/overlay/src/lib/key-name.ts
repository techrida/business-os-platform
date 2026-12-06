/** What Next's `userAgent()` reports, reduced to the parts a key name uses. */
export interface KeyNameAgent {
  browser: { name?: string | undefined };
  device: { vendor?: string | undefined; model?: string | undefined };
  os: { name?: string | undefined };
}

export const UNKNOWN_KEY_NAME = 'Unknown device';

function present(values: (string | undefined)[]): string[] {
  return values.map((value) => value?.trim() ?? '').filter((value) => value !== '');
}

/** The name a new passkey or security key gets when the person gave none, for example "Apple iPhone, iOS, Safari" or "Linux, Chrome". */
export function defaultKeyName(agent: KeyNameAgent): string {
  const device = present([agent.device.vendor, agent.device.model]).join(' ');
  const parts = present([device, agent.os.name, agent.browser.name]);
  return parts.length === 0 ? UNKNOWN_KEY_NAME : parts.join(', ');
}
