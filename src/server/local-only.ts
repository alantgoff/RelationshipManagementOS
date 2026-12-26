/**
 * Without Clerk, a production build trusts whoever can reach it (ALLOW_DEV_AUTH),
 * so it must answer only to this computer's own name. The server listening on
 * 127.0.0.1 keeps other machines out; checking the Host header keeps out a web
 * page whose domain has been pointed at 127.0.0.1 to read the app through the
 * owner's browser (DNS rebinding).
 */
export function isLocalHost(host: string | null): boolean {
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host ?? "");
}
