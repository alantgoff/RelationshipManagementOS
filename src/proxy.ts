import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { APP_HEADER, isFromApp, isLocalHost } from "@/server/local-only";
import { PUBLIC_ROUTE_PATTERNS } from "@/server/public-routes";

const clerkEnabled =
  Boolean(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) && Boolean(process.env.CLERK_SECRET_KEY);

/** Webhooks and cron authenticate themselves (signing secret, CRON_SECRET), so Clerk must let them through. */
const isPublic = createRouteMatcher(PUBLIC_ROUTE_PATTERNS);

const withClerk = clerkMiddleware(async (auth, req) => {
  if (!isPublic(req)) await auth.protect();
});

/** Clerk skips Next's own files and anything named like a file, so the sign-in page keeps its icon. */
const CLERK_PATH =
  /^\/(?:(?!_next|.*\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest))|api|trpc)/;

const refuse = () => new NextResponse("This app only answers on this computer.", { status: 403 });

/** Next 16 middleware. */
export default function proxy(req: NextRequest, event: NextFetchEvent) {
  if (!isFromApp(req.headers.get(APP_HEADER))) return refuse();
  if (clerkEnabled) return CLERK_PATH.test(req.nextUrl.pathname) ? withClerk(req, event) : NextResponse.next();
  // Development, or the app installed on the owner's own computer, which answers only to that computer.
  const installed = process.env.NODE_ENV === "production" && process.env.ALLOW_DEV_AUTH === "1";
  return installed && !isLocalHost(req.headers.get("host")) ? refuse() : NextResponse.next();
}

/** Everything but the built scripts and styles: a page or an action also answers at a path that ends like a file. */
export const config = { matcher: ["/((?!_next/static/).*)"] };
