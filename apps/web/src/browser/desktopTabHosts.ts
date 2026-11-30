import { useSyncExternalStore } from "react";

/**
 * Whether this window hosts each desktop browser tab's live page. Every window that shows a
 * thread holds its tabs, but only the host mounts a webview; the others show a placeholder.
 */
const hostedByTabId = new Map<string, boolean>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setDesktopTabHosted(tabId: string, hosted: boolean): void {
  if (hostedByTabId.get(tabId) === hosted) return;
  hostedByTabId.set(tabId, hosted);
  emit();
}

export function forgetDesktopTabHost(tabId: string): void {
  if (hostedByTabId.delete(tabId)) emit();
}

/** Null until the desktop app answers; the page mounts only once this window is known to host. */
export function useDesktopTabHosted(tabId: string): boolean | null {
  return useSyncExternalStore(subscribe, () => hostedByTabId.get(tabId) ?? null);
}
