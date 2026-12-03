import 'server-only';
import { listUsers } from '@/lib/api-admin';
import { getMemoDirectory } from '@/lib/api-kernel';
import type { Session } from '@/lib/session';
import type { MemberOption } from '@/components/ui/member-picker';

export async function handoverPeople(session: Session): Promise<MemberOption[]> {
  const people: MemberOption[] = [];
  let after: string | null = null;
  try {
    do {
      const page = await listUsers(session, {
        limit: 200,
        status: ['active'],
        ...(after ? { after } : {}),
      });
      people.push(
        ...page.items.map((user) => ({
          id: user.id,
          name: user.displayName ?? user.email ?? 'Unnamed staff member',
          role: user.roles.map((role) => role.replaceAll('_', ' ')).join(', '),
          group: user.department?.name,
        })),
      );
      if (page.nextAfter === after) break;
      after = page.nextAfter;
    } while (after);
    return people;
  } catch {
    // Staff without directory administration access can read the existing staff picker directory.
    const directory = await getMemoDirectory(session);
    // Hidden people are listed for the names on existing records; they are never offered anew.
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
