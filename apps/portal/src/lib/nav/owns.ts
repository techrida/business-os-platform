/** True when `pathname` is the area's page or one under it (`/invoices` owns `/invoices/abc`). */
export function ownsPortalPath(owns: readonly string[], pathname: string): boolean {
  return owns.some((base) =>
    base === '/' ? pathname === '/' : pathname === base || pathname.startsWith(`${base}/`),
  );
}
