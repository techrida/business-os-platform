import { OIDC_SECRET_BASIC, type AppInfo, type ZitadelApi } from './zitadel-client.js';

/**
 * Makes an OIDC app a confidential client (client secret basic) and hands the secret its BFF must send to `save`,
 * which writes it to that BFF's env file. `save` gets the secret on every run, so the file always holds it.
 *
 * ZITADEL shows a secret only once, so:
 * - a just-created app brings its secret (`app.clientSecret`);
 * - a confidential app whose secret is saved keeps it: a rerun never rotates it;
 * - otherwise a new secret is generated and saved BEFORE the app is switched to basic. The switch therefore never
 *   leaves ZITADEL wanting a secret that no file holds. A run that stops in between leaves the app public (or
 *   confidential with an unsaved secret), and the next run generates again.
 *
 * A new secret replaces the old one in ZITADEL at once: the BFF must be recreated to read it.
 */
export async function ensureClientSecret(o: {
  api: Pick<ZitadelApi, 'generateOidcClientSecret' | 'setOidcAppSecretBasic'>;
  projectId: string;
  name: string;
  app: AppInfo & { clientSecret?: string };
  saved: string | undefined;
  save: (secret: string) => Promise<void>;
  changed: (message: string) => void;
}): Promise<void> {
  const { api, projectId, name, app } = o;
  if (app.clientSecret) {
    await o.save(app.clientSecret);
    return;
  }
  const confidential = app.authMethodType === OIDC_SECRET_BASIC;
  if (confidential && o.saved) {
    await o.save(o.saved);
    return;
  }
  const secret = await api.generateOidcClientSecret(projectId, app.id);
  await o.save(secret);
  if (confidential) {
    o.changed(
      `generated a new client secret for OIDC app "${name}" (none was saved); ZITADEL refuses the old one from now: ` +
        'recreate the workspace and portal so they send the new one',
    );
    return;
  }
  await api.setOidcAppSecretBasic(projectId, app.id);
  o.changed(
    `made OIDC app "${name}" a confidential client (client secret basic, was ${app.authMethodType})`,
  );
}
