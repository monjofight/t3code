import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { PREVIEW_TAB_HOST_CHANNEL } from "../ipc/channels.ts";
import * as PreviewManager from "./Manager.ts";

/** A holder is one app window's renderer, identified by its webContents id. */
export interface PreviewTabHostChange {
  readonly tabId: string;
  readonly holderId: number;
  readonly hosted: boolean;
}

interface TabHolders {
  readonly holders: Set<number>;
  readonly visible: Set<number>;
  host: number;
  /** The host claimed the tab, so it keeps it until it lets go or another window claims it. */
  claimed: boolean;
}

/**
 * A tab has one live page, run by its host window; other holders show a placeholder. The host
 * moves when it lets go, when a holder shows the tab while the host does not, or on a claim.
 * A claimed tab moves only when its host lets go or on another claim. Two windows that both
 * show a tab never trade it, so focus changes never reload the page.
 */
export class PreviewTabHostTable {
  readonly #tabs = new Map<string, TabHolders>();
  /** Lower ranks are more recently focused; the successor is the best-ranked holder. */
  readonly #rank: (holderId: number) => number;

  constructor(rank: (holderId: number) => number) {
    this.#rank = rank;
  }

  isHosted(tabId: string, holderId: number): boolean {
    return this.#tabs.get(tabId)?.host === holderId;
  }

  hostOf(tabId: string): number | undefined {
    return this.#tabs.get(tabId)?.host;
  }

  /** Returns whether the holder hosts the tab. The first holder always does. */
  acquire(tabId: string, holderId: number): boolean {
    const tab = this.#tabs.get(tabId);
    if (tab === undefined) {
      this.#tabs.set(tabId, {
        holders: new Set([holderId]),
        visible: new Set(),
        host: holderId,
        claimed: false,
      });
      return true;
    }
    tab.holders.add(holderId);
    return tab.host === holderId;
  }

  /** `close` is true when no window holds the tab anymore. */
  release(
    tabId: string,
    holderId: number,
  ): { readonly close: boolean; readonly changes: ReadonlyArray<PreviewTabHostChange> } {
    const tab = this.#tabs.get(tabId);
    if (tab === undefined || !tab.holders.delete(holderId)) return { close: false, changes: [] };
    tab.visible.delete(holderId);
    if (tab.holders.size === 0) {
      this.#tabs.delete(tabId);
      return { close: true, changes: [] };
    }
    if (tab.host !== holderId) return { close: false, changes: [] };
    tab.claimed = false;
    return { close: false, changes: this.#moveHost(tabId, tab, this.#successor(tab)) };
  }

  setVisible(
    tabId: string,
    holderId: number,
    visible: boolean,
  ): ReadonlyArray<PreviewTabHostChange> {
    const tab = this.#tabs.get(tabId);
    if (tab === undefined || !tab.holders.has(holderId)) return [];
    if (visible) tab.visible.add(holderId);
    else tab.visible.delete(holderId);
    if (tab.claimed) return [];
    if (visible) {
      return tab.host !== holderId && !tab.visible.has(tab.host)
        ? this.#moveHost(tabId, tab, holderId)
        : [];
    }
    if (tab.host !== holderId || tab.visible.size === 0) return [];
    return this.#moveHost(tabId, tab, this.#successor(tab));
  }

  claim(tabId: string, holderId: number): ReadonlyArray<PreviewTabHostChange> {
    const tab = this.#tabs.get(tabId);
    if (tab === undefined || !tab.holders.has(holderId)) return [];
    tab.claimed = true;
    return this.#moveHost(tabId, tab, holderId);
  }

  /**
   * A window closed or reloaded. Its tabs move to other holders; a tab no window holds stays
   * open, as it does across a reload today, so an agent keeps its page until a window remounts it.
   */
  removeHolder(holderId: number): ReadonlyArray<PreviewTabHostChange> {
    const changes: PreviewTabHostChange[] = [];
    for (const tabId of this.#tabs.keys()) {
      changes.push(...this.release(tabId, holderId).changes);
    }
    return changes;
  }

  #successor(tab: TabHolders): number {
    const byRank = (left: number, right: number) => this.#rank(left) - this.#rank(right);
    const visible = [...tab.visible].toSorted(byRank);
    return visible[0] ?? [...tab.holders].toSorted(byRank)[0] ?? tab.host;
  }

  #moveHost(tabId: string, tab: TabHolders, next: number): ReadonlyArray<PreviewTabHostChange> {
    const previous = tab.host;
    if (previous === next) return [];
    tab.host = next;
    const changes: PreviewTabHostChange[] = [{ tabId, holderId: next, hosted: true }];
    if (tab.holders.has(previous)) changes.unshift({ tabId, holderId: previous, hosted: false });
    return changes;
  }
}

export class PreviewTabHosts extends Context.Service<
  PreviewTabHosts,
  {
    /** Holds the tab for the sender's window and creates it on first use. Returns hosting. */
    readonly acquire: (
      tabId: string,
      sender: { readonly id: number },
      create: Effect.Effect<void, PreviewManager.PreviewManagerError>,
    ) => Effect.Effect<boolean, PreviewManager.PreviewManagerError>;
    /** Lets go of the tab for the sender's window and closes it once no window holds it. */
    readonly release: (
      tabId: string,
      sender: { readonly id: number },
    ) => Effect.Effect<void, PreviewManager.PreviewManagerError>;
    readonly setVisible: (
      tabId: string,
      sender: { readonly id: number },
      visible: boolean,
    ) => Effect.Effect<void>;
    readonly claim: (tabId: string, sender: { readonly id: number }) => Effect.Effect<void>;
    /**
     * Sends a tab's event to the window that runs its page, so one event acts once. A tab no
     * window holds goes to the main window.
     */
    readonly sendToHost: (
      tabId: string,
      channel: string,
      ...args: ReadonlyArray<unknown>
    ) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/preview/TabHosts/PreviewTabHosts") {}

const make = Effect.gen(function* () {
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const manager = yield* PreviewManager.PreviewManager;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  let focusOrder: ReadonlyArray<number> = [];
  const table = new PreviewTabHostTable((holderId) => {
    const index = focusOrder.indexOf(holderId);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  });
  // Each observed renderer's lifetime; `ended` flips the moment it closes or reloads.
  const lifetimes = new Map<number, { ended: boolean }>();

  const refreshFocusOrder = electronWindow.appWindows.pipe(
    Effect.map((windows) => {
      focusOrder = windows.map((window) => window.webContents.id);
      return windows;
    }),
  );

  const notify = Effect.fn("PreviewTabHosts.notify")(function* (
    changes: ReadonlyArray<PreviewTabHostChange>,
  ) {
    if (changes.length === 0) return;
    const windows = yield* refreshFocusOrder;
    for (const change of changes) {
      const window = windows.find((candidate) => candidate.webContents.id === change.holderId);
      if (window === undefined || window.webContents.isDestroyed()) continue;
      window.webContents.send(PREVIEW_TAB_HOST_CHANNEL, change.tabId, change.hosted);
    }
  });

  const removeHolder = Effect.fn("PreviewTabHosts.removeHolder")(function* (holderId: number) {
    yield* refreshFocusOrder;
    yield* notify(table.removeHolder(holderId));
  });

  // A reload or close drops the renderer's leases without a release.
  const observe = Effect.fn("PreviewTabHosts.observe")(function* (sender: { readonly id: number }) {
    const known = lifetimes.get(sender.id);
    if (known !== undefined) return known;
    const window = yield* electronWindow.appWindowForSender(sender);
    if (window._tag === "None") return undefined;
    const webContents = window.value.webContents;
    const lifetime = { ended: false };
    lifetimes.set(sender.id, lifetime);
    const forget = () => {
      webContents.removeListener("did-start-navigation", onNavigation);
      webContents.removeListener("destroyed", forget);
      lifetime.ended = true;
      lifetimes.delete(sender.id);
      runFork(removeHolder(sender.id));
    };
    const onNavigation = (event: { readonly isMainFrame: boolean; isSameDocument: boolean }) => {
      if (event.isMainFrame && !event.isSameDocument) forget();
    };
    webContents.on("did-start-navigation", onNavigation);
    webContents.on("destroyed", forget);
    return lifetime;
  });

  return PreviewTabHosts.of({
    acquire: Effect.fn("PreviewTabHosts.acquire")(function* (tabId, sender, create) {
      const lifetime = yield* observe(sender);
      // Creating an existing tab is a no-op, so every holder can ask; a failed create holds nothing.
      yield* create;
      // A renderer that closed or reloaded while the tab was created must not become its host.
      if (lifetime?.ended) return false;
      yield* refreshFocusOrder;
      return table.acquire(tabId, sender.id);
    }),
    release: Effect.fn("PreviewTabHosts.release")(function* (tabId, sender) {
      yield* refreshFocusOrder;
      const { close, changes } = table.release(tabId, sender.id);
      yield* notify(changes);
      if (close) yield* manager.closeTab(tabId);
    }),
    setVisible: Effect.fn("PreviewTabHosts.setVisible")(function* (tabId, sender, visible) {
      yield* refreshFocusOrder;
      yield* notify(table.setVisible(tabId, sender.id, visible));
    }),
    claim: Effect.fn("PreviewTabHosts.claim")(function* (tabId, sender) {
      yield* refreshFocusOrder;
      yield* notify(table.claim(tabId, sender.id));
    }),
    sendToHost: Effect.fn("PreviewTabHosts.sendToHost")(function* (tabId, channel, ...args) {
      const windows = yield* refreshFocusOrder;
      const host = table.hostOf(tabId);
      const window =
        host === undefined
          ? windows[0]
          : windows.find((candidate) => candidate.webContents.id === host);
      if (window === undefined || window.webContents.isDestroyed()) return;
      window.webContents.send(channel, ...args);
    }),
  });
});

export const layer = Layer.effect(PreviewTabHosts, make);
