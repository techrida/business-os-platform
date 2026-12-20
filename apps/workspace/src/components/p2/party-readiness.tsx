import type { PartyAction, PartyReadinessDto } from '@bos/contracts';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';

/**
 * Q-5/Q-6 readiness UI for the unified party: the warning box an organization page shows while an action is
 * blocked, and the inline warning a contact row shows when the person has no email or phone. Both read the data the
 * API sends (`GET /v1/parties/:id/readiness`), so the page and the contact row never disagree with the action gate.
 */

/** Every unique blocking message in `readiness`, in first-seen order. Ready actions add nothing. */
export function partyReadinessMessages(
  readiness: readonly PartyReadinessDto[],
  actions?: readonly PartyAction[],
): string[] {
  const wanted = actions === undefined ? null : new Set(actions);
  const seen = new Set<string>();
  const messages: string[] = [];
  for (const row of readiness) {
    if (row.ready) continue;
    if (wanted !== null && !wanted.has(row.action)) continue;
    for (const issue of row.issues) {
      if (seen.has(issue.message)) continue;
      seen.add(issue.message);
      messages.push(issue.message);
    }
  }
  return messages;
}

export interface PartyReadinessWarningProps {
  /** The readiness rows from `GET /v1/parties/:id/readiness`. */
  readiness: readonly PartyReadinessDto[];
  /** Warn about only these actions; by default every action the API reported. */
  actions?: readonly PartyAction[] | undefined;
  /** Where "Edit details" goes; no link when null or absent. */
  editHref?: string | null | undefined;
  title?: string | undefined;
}

/**
 * The warning box at the top of an organization page while an action gate blocks (Q-5, Q-6). One alert lists every
 * distinct missing detail, so five blocked actions do not repeat the same address warning five times.
 */
export function PartyReadinessWarning({
  readiness,
  actions,
  editHref,
  title = 'Some actions are blocked until this profile is complete',
}: PartyReadinessWarningProps) {
  const messages = partyReadinessMessages(readiness, actions);
  if (messages.length === 0) return null;
  return (
    <Alert
      tone="warning"
      role="status"
      title={title}
      actions={editHref ? <a href={editHref}>Edit details</a> : null}
    >
      <ul>
        {messages.map((message) => (
          <li key={message}>{message}</li>
        ))}
      </ul>
    </Alert>
  );
}

/** The channels an inline contact warning looks at; a party contact DTO, or the fields an edit form holds. */
export interface ContactChannels {
  fullName?: string | null | undefined;
  /** The legacy single email address; the primary one while `emails` is the full list. */
  email?: string | null | undefined;
  emails?: readonly { email: string }[] | null | undefined;
  phones?: readonly { e164: string }[] | null | undefined;
}

export interface ContactReadinessWarnings {
  missingEmail: boolean;
  missingPhone: boolean;
}

/** What a contact row should warn about: no email address, no phone number, or both. */
export function contactReadinessWarnings(contact: ContactChannels): ContactReadinessWarnings {
  const hasEmail =
    (contact.emails?.length ?? 0) > 0 ||
    (contact.email !== undefined && contact.email !== null && contact.email.trim() !== '');
  const hasPhone = (contact.phones?.length ?? 0) > 0;
  return { missingEmail: !hasEmail, missingPhone: !hasPhone };
}

/**
 * The inline warning badge on a contact row (Q-6). Contacts are shared by every role, so a person without a way to
 * be reached is flagged where they are listed; nothing renders once the contact has an email and a phone.
 */
export function ContactReadinessBadge({ contact }: { contact: ContactChannels }) {
  const { missingEmail, missingPhone } = contactReadinessWarnings(contact);
  if (!missingEmail && !missingPhone) return null;
  const text =
    missingEmail && missingPhone ? 'No email or phone' : missingEmail ? 'No email' : 'No phone';
  return <Badge tone="warning">{text}</Badge>;
}
