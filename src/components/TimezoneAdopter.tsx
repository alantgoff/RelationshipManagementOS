"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { adoptTimezone } from "@/server/actions/settings";
import { act } from "@/lib/act";

const OFFERED = "rmos.timezone-offered";

/**
 * Offers the browser's timezone to the server once per browser session. The
 * server takes it only while the owner has not picked one in Settings, so this
 * renders nothing and never overrides a choice.
 */
export function TimezoneAdopter({ current }: { current: string }) {
  const router = useRouter();
  useEffect(() => {
    let zone: string | undefined;
    try {
      zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return;
    }
    if (!zone || zone === current) return;
    try {
      if (sessionStorage.getItem(OFFERED) === zone) return;
      sessionStorage.setItem(OFFERED, zone);
    } catch {
      // No session storage (private mode): offering again on the next page is harmless.
    }
    act(adoptTimezone, zone)
      .then((r) => r.adopted && router.refresh())
      .catch(() => {});
  }, [current, router]);
  return null;
}
