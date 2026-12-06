import type { Metadata } from 'next';

import { Alert } from '@/components/ui/alert';
import { LinkButton } from '@/components/ui/button';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { failureOf, getMemoDirectory } from '@/lib/api-kernel';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { memoDraftAccount } from '@/lib/memo-working-draft';

import { createMemoAction } from '../actions';
import { MemoForm } from '../memo-form';
import styles from '../memo-pages.module.css';

export const metadata: Metadata = { title: 'New memo · Business OS' };

export default async function NewMemoPage() {
  const session = await requireStaffSession('/memos/new');
  const mayCreate = hasGrant(await getGrants(session), 'memo.create');
  if (!mayCreate) {
    return (
      <Page>
        <Breadcrumb items={[{ label: 'Memos', href: '/memos' }, { label: 'New memo' }]} />
        <PageHeader title="New memo" />
        <Alert
          tone="info"
          role="status"
          title="Your roles do not include creating memos"
          actions={
            <LinkButton href="/memos" variant="secondary">
              Back to memos
            </LinkButton>
          }
        >
          You can still open the memos your roles let you read. Ask an administrator if you need to
          create one.
        </Alert>
      </Page>
    );
  }
  let directory;
  try {
    directory = await getMemoDirectory(session);
  } catch (error) {
    const forbidden = failureOf(error).status === 403;
    return (
      <Page>
        <Breadcrumb items={[{ label: 'Memos', href: '/memos' }, { label: 'New memo' }]} />
        <PageHeader title="New memo" />
        <Alert
          tone="error"
          role="alert"
          title={forbidden ? 'You cannot create a memo' : 'The memo form did not load'}
          actions={
            <a href={forbidden ? '/memos' : '/memos/new'}>
              {forbidden ? 'Back to memos' : 'Try again'}
            </a>
          }
        >
          {forbidden ? 'Your account can open memos it has permission to view.' : null}
        </Alert>
      </Page>
    );
  }
  return (
    <Page className={styles.formPage}>
      <Breadcrumb items={[{ label: 'Memos', href: '/memos' }, { label: 'New memo' }]} />
      <PageHeader
        title="New memo"
        description="Your draft saves as you type. Next saves the memo and shows the approval route before you submit."
      />
      <MemoForm
        directory={directory}
        action={createMemoAction}
        initial={{ title: '', body: '' }}
        submitLabel="Next"
        draftAccount={memoDraftAccount(session)}
      />
    </Page>
  );
}
