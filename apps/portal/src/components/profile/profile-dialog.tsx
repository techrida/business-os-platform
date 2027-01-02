'use client';

import type { MyProfile } from '@bos/contracts';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';

import { Alert } from '@/components/portal/alert';
import { PortalFooter } from '@/components/portal/portal-footer';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Input } from '@/components/portal/field';
import { ImageUpload } from '@/components/ui/image-upload';
import { toast } from '@/components/ui/toast';

import { meRequest, PROFILE_PARAM, PROFILE_SECURITY, type MeResult } from './me-client';
import { ProfileSecurity } from './profile-security';
import styles from './profile-dialog.module.css';

export interface ProfileDialogProps {
  /** The signed-in person's `app.users.id`: the initials colour of the button's picture. */
  userId: string;
  /** The name on the button: the picture's initials and alt text. */
  name: string;
  imageDocumentId: string | null;
  /** The person holds `profile.avatar.write` (from `/v1/me`). Without it the picture shows but offers no upload. */
  canSetPicture: boolean;
  /** The trigger button's class: the whole button opens the dialog. */
  className?: string | undefined;
  /** The text beside the picture (the name). */
  children: ReactNode;
}

/**
 * The top bar's account button that opens the person's own profile: picture, name, company role, and their sign-in
 * methods. Ported from the workspace's shell/profile-dialog.tsx. The API decides what may change; the dialog only
 * offers what the answer allows. After a change the server components reload, so the button picks up the new name and
 * picture.
 */
export function ProfileDialog({
  userId,
  name,
  imageDocumentId,
  canSetPicture,
  className,
  children,
}: ProfileDialogProps) {
  // A new picture answers 404 until its scan clears, and Avatar does not retry a picture that failed. Closing the
  // dialog gives the button's picture a fresh try, so it appears without a full reload.
  const [revision, setRevision] = useState(0);
  // Back from the fresh sign-in a security change asked for: the page opens with the dialog showing again.
  const params = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(() => params.get(PROFILE_PARAM) === PROFILE_SECURITY);
  useEffect(() => {
    if (params.get(PROFILE_PARAM) !== PROFILE_SECURITY) return;
    const rest = new URLSearchParams(params.toString());
    rest.delete(PROFILE_PARAM);
    const query = rest.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [params, pathname, router]);
  return (
    <Dialog
      title="Your profile"
      size="medium"
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setRevision((r) => r + 1);
      }}
      trigger={
        <button type="button" className={className}>
          <Avatar key={revision} name={name} seedId={userId} imageDocumentId={imageDocumentId} />
          <span className="sr-only">Your profile: </span>
          {children}
        </button>
      }
      footer={
        <DialogClose asChild>
          <Button variant="secondary">Close</Button>
        </DialogClose>
      }
    >
      <ProfileBody canSetPicture={canSetPicture} />
    </Dialog>
  );
}

/** Mounted only while the dialog is open, so every opening reads fresh data and closing drops it. */
function ProfileBody({ canSetPicture }: { canSetPicture: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const telemetryHref = pathname.startsWith('/vendor') ? '/vendor/telemetry' : '/telemetry';
  const [profile, setProfile] = useState<MyProfile | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const apply = useCallback((result: MeResult<MyProfile>) => {
    if (result.ok) {
      setProfile(result.data);
      setLoadError(null);
    } else {
      setLoadError(result.message);
    }
  }, []);
  const load = useCallback(() => {
    void meRequest<MyProfile>('/api/me/profile').then(apply);
  }, [apply]);

  useEffect(() => {
    let live = true;
    void meRequest<MyProfile>('/api/me/profile').then((result) => {
      if (live) apply(result);
    });
    return () => {
      live = false;
    };
  }, [apply]);

  if (profile === null) {
    return loadError === null ? (
      <p className={styles.loading} role="status">
        Loading your profile
      </p>
    ) : (
      <Alert
        tone="error"
        role="alert"
        title="Your profile could not be loaded."
        actions={
          <Button variant="secondary" size="small" onClick={load}>
            Try again
          </Button>
        }
      >
        {loadError}
      </Alert>
    );
  }

  const shownName =
    profile.displayName?.trim() || `${profile.givenName} ${profile.familyName}`.trim();
  // The company setting decides how a picture may change; without the grant the API refuses any change, so it is fixed.
  const picture = canSetPicture ? profile.picture : 'fixed';
  return (
    <div className={styles.body}>
      <section
        className={styles.header}
        aria-label="Picture and name"
        data-layout={picture === 'fixed' ? 'beside' : 'stacked'}
      >
        <div className={styles.picture}>
          <ImageUpload
            ownerType="user_avatar"
            ownerId={profile.id}
            imageDocumentId={profile.avatarDocumentId}
            name={shownName}
            seedId={profile.id}
            shape="circle"
            fit="cover"
            size="xlarge"
            label="Your profile picture"
            readOnly={picture === 'fixed'}
            addOnly={picture === 'add_once'}
            onChange={() => {
              load();
              router.refresh();
            }}
          />
          {picture === 'add_once' ? (
            <p className={styles.note}>
              You can add a picture once. It cannot be changed after that.
            </p>
          ) : null}
        </div>
        <div className={styles.identity}>
          <NameBlock
            profile={profile}
            shownName={shownName}
            onSaved={(next) => {
              setProfile(next);
              router.refresh();
            }}
          />
          <p className={styles.role}>{roleLabel(profile.roles)}</p>
        </div>
      </section>
      <div className={styles.preferenceLink}>
        <Link href={telemetryHref}>Telemetry preferences</Link>
        <span>Choose whether diagnostic telemetry is collected for your account.</span>
      </div>
      <ProfileSecurity />
      <PortalFooter />
    </div>
  );
}

/** The portal's words for its roles, as on the company users page. */
const ROLE_LABELS: Readonly<Record<string, string>> = {
  customer_admin: 'Customer admin',
  customer_user: 'Customer user',
  vendor_user: 'Vendor user',
};

function roleLabel(roles: readonly string[]): string {
  return roles.map((role) => ROLE_LABELS[role] ?? role.replace(/[_-]+/g, ' ')).join(', ');
}

/** ZITADEL's cap on a display name, which is the first and last name joined by a space. */
const NAME_MAX = 200;

function namePartError(value: string, empty: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed === '') return empty;
  if (trimmed.length > NAME_MAX) return `Use at most ${NAME_MAX} characters.`;
  return undefined;
}

/** The name as text, or, for someone allowed to change it, a click-to-edit pair of fields. */
function NameBlock({
  profile,
  shownName,
  onSaved,
}: {
  profile: MyProfile;
  shownName: string;
  onSaved: (next: MyProfile) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [given, setGiven] = useState(profile.givenName);
  const [family, setFamily] = useState(profile.familyName);
  const [errors, setErrors] = useState<{ given?: string | undefined; family?: string | undefined }>(
    {},
  );
  const [saving, setSaving] = useState(false);

  if (!editing) {
    return (
      <div className={styles.nameRow}>
        <p className={styles.name}>{shownName}</p>
        {profile.canEditName ? (
          <Button
            variant="ghost"
            size="small"
            onClick={() => {
              setGiven(profile.givenName);
              setFamily(profile.familyName);
              setErrors({});
              setEditing(true);
            }}
          >
            Edit name
          </Button>
        ) : null}
      </div>
    );
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const givenName = given.trim();
    const familyName = family.trim();
    const next = {
      given: namePartError(given, 'Enter your first name.'),
      family:
        namePartError(family, 'Enter your last name.') ??
        (givenName.length + 1 + familyName.length > NAME_MAX
          ? `First and last name together may be at most ${NAME_MAX - 1} characters.`
          : undefined),
    };
    setErrors(next);
    if (next.given || next.family) return;
    setSaving(true);
    const result = await meRequest<MyProfile>('/api/me/profile/name', {
      method: 'PUT',
      body: { givenName, familyName },
    });
    setSaving(false);
    if (!result.ok) {
      toast.error(result.message);
      return;
    }
    toast.success('Name saved');
    setEditing(false);
    onSaved(result.data);
  }

  return (
    <form className={styles.nameForm} onSubmit={(event) => void save(event)} noValidate>
      <div className={styles.nameFields}>
        <Field label="First name" error={errors.given}>
          {(control) => (
            <Input
              {...control}
              value={given}
              onChange={(e) => setGiven(e.currentTarget.value)}
              autoComplete="given-name"
              placeholder="e.g. Penny"
              maxLength={NAME_MAX}
              autoFocus
            />
          )}
        </Field>
        <Field label="Last name" error={errors.family}>
          {(control) => (
            <Input
              {...control}
              value={family}
              onChange={(e) => setFamily(e.currentTarget.value)}
              autoComplete="family-name"
              placeholder="e.g. Pincher"
              maxLength={NAME_MAX}
            />
          )}
        </Field>
      </div>
      <div className={styles.inlineActions}>
        <Button type="submit" size="small" disabled={saving} aria-busy={saving || undefined}>
          Save
        </Button>
        <Button
          variant="secondary"
          size="small"
          disabled={saving}
          onClick={() => setEditing(false)}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
