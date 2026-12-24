/**
 * Where to go after signing in, from the `return_to` in the address.
 * Anyone can write that link, so only paths on this site are allowed.
 */
export function safeReturnPath(returnTo: string | undefined): string {
  if (!returnTo) return "/";
  const { origin } = window.location;
  const url = URL.parse(`/${returnTo}`, origin);
  if (url?.origin !== origin) return "/";
  // "x/..//evil.example" becomes "//evil.example", which is another site again
  return url.pathname.replace(/^\/+/, "/") + url.search + url.hash;
}
