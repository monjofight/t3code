/**
 * Calls back with the new value when another window of this app saves `key` in localStorage.
 * The browser fires `storage` only in the windows that did not write.
 */
export function subscribeOtherWindowSaves(
  key: string,
  listener: (newValue: string | null) => void,
): () => void {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") {
    return () => {};
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key !== key) return;
    try {
      if (event.storageArea !== window.localStorage) return;
    } catch {
      return;
    }
    listener(event.newValue);
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

/**
 * Windows of this app share localStorage but not memory, and each saved store writes its whole
 * state. When another window saves a store, reload it here so this window's next save does not
 * write back the older copy. Only for stores that save on every change: a store that delays its
 * saves has unsaved changes a reload would drop, so it merges other windows' saves itself.
 */
export function syncPersistedStoreAcrossWindows(store: {
  readonly persist: {
    readonly getOptions: () => { readonly name?: string | undefined };
    readonly rehydrate: () => Promise<void> | void;
  };
}): () => void {
  const name = store.persist.getOptions().name;
  if (name === undefined) return () => {};
  return subscribeOtherWindowSaves(name, () => void store.persist.rehydrate());
}
