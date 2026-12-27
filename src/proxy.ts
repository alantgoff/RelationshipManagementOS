import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { NextResponse, type NextRequest } from "next/server";
import { isLocalHost } from "@/server/local-only";
import { PUBLIC_ROUTE_PATTERNS } from "@/server/public-routes";

const clerkEnabled =
  Boolean(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) && Boolean(process.env.CLERK_SECRET_KEY);

/** Webhooks and cron authenticate themselves (signing secret, CRON_SECRET), so Clerk must let them through. */
const isPublic = createRouteMatcher(PUBLIC_ROUTE_PATTERNS);

const withClerk = clerkMiddleware(async (auth, req) => {
  if (!isPublic(req)) await auth.protect();
});

/** Without Clerk: development, or the app installed on the owner's own computer, which answers only to that computer. */
const withoutClerk = (req: NextRequest) =>
  process.env.NODE_ENV === "production" && process.env.ALLOW_DEV_AUTH === "1" && !isLocalHost(req.headers.get("host"))
    ? new NextResponse("This app only answers on this computer.", { status: 403 })
    : NextResponse.next();

/** Next 16 middleware. */
export default clerkEnabled ? withClerk : withoutClerk;

export const config = {
  matcher: ["/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)", "/(api|trpc)(.*)"],
};
