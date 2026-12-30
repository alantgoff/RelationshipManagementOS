export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const DEFAULT_SIZE = { width: 1180, height: 820 };
/** How much of the window has to be on a screen for it to be found and dragged. */
const REACHABLE = 80;

/** Where the window was last time; its size alone when that place is on a screen no longer there. */
export function placeOn(saved: unknown, screens: Rect[]): Partial<Rect> & typeof DEFAULT_SIZE {
  const r = saved as Rect | null;
  if (!r || ![r.x, r.y, r.width, r.height].every(Number.isFinite)) return DEFAULT_SIZE;
  const { x, y, width, height } = r;
  const seen = screens.some((s) => x + width > s.x + REACHABLE && x < s.x + s.width - REACHABLE && y >= s.y - 1 && y < s.y + s.height - REACHABLE);
  return seen ? { x, y, width, height } : { width, height };
}

/** Links that open in the owner's browser or mail. Anything else a page asks for is ignored: a page must not start other programs. */
export function opensOutside(url: string): boolean {
  return URL.canParse(url) && ["http:", "https:", "mailto:"].includes(new URL(url).protocol);
}

export const sameOrigin = (url: string, origin: string | undefined): boolean => Boolean(origin) && URL.canParse(url) && new URL(url).origin === origin;

/** The small window shown while the owner waits. */
export const waitingPage = (what: string): string =>
  `data:text/html;charset=utf-8,${encodeURIComponent(
    `<!doctype html><meta name="color-scheme" content="light dark"><title>Relationship OS</title><body style="margin:0;height:100vh;display:grid;place-items:center;font:15px system-ui">${what}`,
  )}`;
