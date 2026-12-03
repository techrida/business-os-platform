import 'server-only';
import { ApiError } from '@/lib/api';
import { getMemoDirectory } from '@/lib/api-kernel';
import { listUsers } from '@/lib/api-admin';
import { listCustomers } from '@/components/p2/customers/api';
import type { Session } from '@/lib/session';
import type { MemberOption } from '@/components/ui/member-picker';
import { label } from './model';

export async function projectPeople(session: Session): Promise<MemberOption[]> {
  const people: MemberOption[] = [];
  let after: string | undefined;
  try {
    do {
      const result = await listUsers(session, { limit: 100, ...(after ? { after } : {}) });
      people.push(
        ...result.items.map((person) => ({
          id: person.id,
          name: person.displayName ?? person.email ?? 'Unnamed staff member',
          role: person.roles.map(label).join(', '),
          disabled: person.status !== 'active',
        })),
      );
      if (!result.nextAfter || result.nextAfter === after) break;
      after = result.nextAfter;
    } while (after);
    return people;
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 403) throw error;
    const directory = await getMemoDirectory(session);
    // Hidden people are listed for the names on existing records; they are never added anew.
    return directory.people
      .filter((person) => person.hidden !== true)
      .map((person) => ({
        id: person.userId,
        name: person.name,
        role: [person.jobTitle, person.department].filter(Boolean).join(' · '),
        group: person.department,
      }));
  }
}
export async function projectCustomers(session: Session) {
  const options: { value: string; label: string }[] = [];
  for (let offset = 0; ; offset += 100) {
    const result = await listCustomers(session, { limit: 100, offset });
    options.push(
      ...result.items.map((customer) => ({ value: customer.id, label: customer.legalName })),
    );
    if (result.items.length < 100 || (result.total !== null && options.length >= result.total))
      return options;
  }
}
