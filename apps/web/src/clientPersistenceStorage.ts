import { ClientSettingsSchema, type ClientSettings } from "@t3tools/contracts";

import { getLocalStorageItem, setLocalStorageItem } from "./hooks/useLocalStorage";

const CLIENT_SETTINGS_STORAGE_KEY = "t3code:client-settings:v1";

function hasWindow(): boolean {
  return typeof window !== "undefined";
}

export function readBrowserClientSettings(): ClientSettings | null {
  if (!hasWindow()) {
    return null;
  }

  return getLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, ClientSettingsSchema);
}

/** Another browser tab of this app saved client settings. */
export function subscribeBrowserClientSettings(
  listener: (settings: ClientSettings) => void,
): () => void {
  if (!hasWindow()) return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key !== CLIENT_SETTINGS_STORAGE_KEY) return;
    const settings = readBrowserClientSettings();
    if (settings !== null) listener(settings);
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

export function writeBrowserClientSettings(settings: ClientSettings): void {
  if (!hasWindow()) {
    return;
  }

  setLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, settings, ClientSettingsSchema);
}
