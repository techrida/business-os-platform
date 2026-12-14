import Link from 'next/link';

export function EmployeeRecordLink({ employeeId }: { employeeId: string | undefined }) {
  return employeeId ? <Link href={`/people/${employeeId}`}>Employee record</Link> : null;
}
