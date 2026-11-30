import type { ScopedThreadRef } from "@t3tools/contracts";

import { buildThreadRouteParams } from "~/threadRoutes";

/** The renderer route of a thread, as the router writes it: `/<environment>/<thread>`. */
function threadWindowRoute(ref: ScopedThreadRef): string {
  const { environmentId, threadId } = buildThreadRouteParams(ref);
  return `/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
}

/**
 * Opens another app window at a route, or at the start page. The desktop app opens its own
 * window; a browser opens a new tab or window of this same web app.
 */
export function openAppWindow(route?: string): void {
  const bridge = window.desktopBridge;
  if (bridge) {
    void bridge.openWindow(route === undefined ? {} : { route }).catch(() => undefined);
    return;
  }
  window.open(new URL(route ?? "/", window.location.origin).href, "_blank", "noopener");
}

export function openThreadInNewWindow(ref: ScopedThreadRef): void {
  openAppWindow(threadWindowRoute(ref));
}
