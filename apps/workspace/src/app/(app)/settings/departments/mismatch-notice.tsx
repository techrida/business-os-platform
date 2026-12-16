import Link from 'next/link';
import { Alert } from '@/components/ui/alert';

export function DepartmentMismatchNotice({ mismatch }: { mismatch: boolean }) {
  return mismatch ? (
    <Alert
      tone="warning"
      title="Department differs from the HR record"
      actions={<Link href="/people/gaps">Open the gaps list</Link>}
    />
  ) : null;
}
