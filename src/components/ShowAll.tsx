import Link from "next/link";

/**
 * How many rows a list opens with. A few thousand at once make a page of several megabytes. High enough that nobody
 * meets it before search unlocks (spec 0003): until then a person past the limit could only be found with "Show all".
 */
export const LIST_OPENS_WITH = 500;

/** Under a list cut to its first rows: how many there are, and a link to all of them. Nothing for a list that fits. */
export function ShowAll({ total, href }: { total: number; href: string }) {
  if (total <= LIST_OPENS_WITH) return null;
  return (
    <p className="border-t border-border px-4 py-3 text-sm text-muted" data-testid="show-all">
      Showing the first {LIST_OPENS_WITH} of {total}. <Link href={href} className="underline hover:text-foreground">Show all</Link>
    </p>
  );
}
