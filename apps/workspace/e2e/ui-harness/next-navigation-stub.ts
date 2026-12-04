/** `next/navigation` for the harness: the page has no router, so a refresh does nothing. */
export function useRouter() {
  return { refresh() {}, push() {}, replace() {}, back() {}, prefetch() {} };
}
