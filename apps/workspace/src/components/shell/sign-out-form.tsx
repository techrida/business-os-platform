'use client';

import type { ReactElement } from 'react';
import { Button } from '@/components/ui/button';
import { clearAllDrafts } from '@/lib/local-draft';

/** The header's sign-out form: removes unsent text kept on this device, then posts as before. */
export function SignOutForm(): ReactElement {
  // POST, not a link: signing out changes state, so a crawler or prefetch must not trigger it.
  return (
    <form noValidate method="post" action="/auth/logout" onSubmit={() => clearAllDrafts()}>
      <Button type="submit" variant="secondary" size="small">
        Sign out
      </Button>
    </form>
  );
}
