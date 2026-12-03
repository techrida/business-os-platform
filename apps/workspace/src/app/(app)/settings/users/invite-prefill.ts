/** What Invite again fills in on Add New User, read from and written to its address. */
export type InvitePrefill = { givenName?: string; familyName?: string; email?: string };

const LIMITS = { givenName: 200, familyName: 200, email: 320 } as const;

/** The prefill in the address of Add New User. A field that is missing, repeated or too long is left out. */
export function invitePrefill(
  params: Record<string, string | string[] | undefined>,
): InvitePrefill {
  const out: InvitePrefill = {};
  for (const key of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) {
    const raw = params[key];
    if (typeof raw !== 'string') continue;
    const value = raw.trim();
    if (value && value.length <= LIMITS[key]) out[key] = value;
  }
  return out;
}

/** Add New User with the name and email of a cancelled invitation filled in (the name splits at its first space). */
export function inviteAgainHref(user: {
  displayName: string | null;
  email: string | null;
}): string {
  const name = (user.displayName ?? '').trim();
  const space = name.indexOf(' ');
  const query = new URLSearchParams({
    givenName: space === -1 ? name : name.slice(0, space),
    familyName: space === -1 ? '' : name.slice(space + 1).trim(),
    email: user.email ?? '',
  });
  return `/settings/users/new?${query.toString()}`;
}
