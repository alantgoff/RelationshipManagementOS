import { safeEqual } from "@/lib/crypto";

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

/** The header the Mac app's window sends its launch secret in. */
export const APP_HEADER = "x-rmos-app";

/**
 * The Mac app makes a new secret at each launch and gives it only to its own
 * window, so nothing else running on the computer can read the records through
 * the app's port. With no secret set (development, a hosted copy) every request
 * passes on to the usual checks.
 */
export function isFromApp(header: string | null, secret = process.env.RMOS_APP_SECRET): boolean {
  return !secret || safeEqual(header ?? "", secret);
}
