import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Electron from "electron";

import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as PreviewManager from "./Manager.ts";
import * as PreviewTabHosts from "./TabHosts.ts";
import { PreviewTabHostTable } from "./TabHosts.ts";

/** An app window whose renderer can be closed by firing its `destroyed` listener. */
const makeWindow = (id: number) => {
  const listeners = new Map<string, () => void>();
  const window = {
    webContents: {
      id,
      isDestroyed: () => false,
      send: () => {},
      on: (event: string, listener: () => void) => void listeners.set(event, listener),
      removeListener: (event: string) => void listeners.delete(event),
    },
  } as unknown as Electron.BrowserWindow;
  return { window, close: () => listeners.get("destroyed")?.() };
};

/** Holders 1, 2 and 3, focused most recently in that order unless a test reorders them. */
const makeTable = (focusOrder: number[] = [1, 2, 3]) =>
  new PreviewTabHostTable((holderId) => {
    const index = focusOrder.indexOf(holderId);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  });

describe("PreviewTabHostTable", () => {
  it("hosts a tab in the first window that holds it and closes it with the last one", () => {
    const table = makeTable();
    assert.isTrue(table.acquire("tab", 1));
    assert.isFalse(table.acquire("tab", 2));

    assert.deepEqual(table.release("tab", 2), { close: false, changes: [] });
    assert.deepEqual(table.release("tab", 1), { close: true, changes: [] });
    // A tab nobody holds starts over with its next holder.
    assert.isTrue(table.acquire("tab", 3));
  });

  it("moves a released tab to a window that shows it, else to the most recently focused", () => {
    const table = makeTable([3, 2, 1]);
    table.acquire("tab", 1);
    table.acquire("tab", 2);
    table.acquire("tab", 3);
    table.setVisible("tab", 1, true);
    table.setVisible("tab", 2, true);

    // Window 3 is focused more recently, but window 2 shows the tab.
    assert.deepEqual(table.release("tab", 1).changes, [
      { tabId: "tab", holderId: 2, hosted: true },
    ]);
    assert.deepEqual(table.release("tab", 2).changes, [
      { tabId: "tab", holderId: 3, hosted: true },
    ]);
  });

  it("follows a window that shows the tab only while the host does not", () => {
    const table = makeTable();
    table.acquire("tab", 1);
    table.acquire("tab", 2);

    // The host shows the tab, so a second window showing it waits for a claim.
    table.setVisible("tab", 1, true);
    assert.deepEqual(table.setVisible("tab", 2, true), []);
    assert.isTrue(table.isHosted("tab", 1));

    // Once the host hides it, the window that still shows it takes over.
    assert.deepEqual(table.setVisible("tab", 1, false), [
      { tabId: "tab", holderId: 1, hosted: false },
      { tabId: "tab", holderId: 2, hosted: true },
    ]);
    // Showing it again in the old host does not take it back.
    assert.deepEqual(table.setVisible("tab", 1, true), []);
    assert.isTrue(table.isHosted("tab", 2));
  });

  it("takes over a background tab as soon as another window shows it", () => {
    const table = makeTable();
    table.acquire("tab", 1);
    table.acquire("tab", 2);

    assert.deepEqual(table.setVisible("tab", 2, true), [
      { tabId: "tab", holderId: 1, hosted: false },
      { tabId: "tab", holderId: 2, hosted: true },
    ]);
  });

  it("moves the tab on claim, only for windows that hold it", () => {
    const table = makeTable();
    table.acquire("tab", 1);
    table.acquire("tab", 2);

    assert.deepEqual(table.claim("tab", 3), []);
    assert.deepEqual(table.claim("tab", 1), []);
    assert.deepEqual(table.claim("tab", 2), [
      { tabId: "tab", holderId: 1, hosted: false },
      { tabId: "tab", holderId: 2, hosted: true },
    ]);

    // A claim holds while either window shows or hides the tab, until another window claims it.
    table.setVisible("tab", 1, true);
    table.setVisible("tab", 2, true);
    assert.deepEqual(table.setVisible("tab", 2, false), []);
    assert.deepEqual(table.setVisible("tab", 1, false), []);
    assert.deepEqual(table.setVisible("tab", 1, true), []);
    assert.isTrue(table.isHosted("tab", 2));
    assert.deepEqual(table.claim("tab", 1), [
      { tabId: "tab", holderId: 2, hosted: false },
      { tabId: "tab", holderId: 1, hosted: true },
    ]);

    // Once the claiming window lets go, the tab follows visibility again.
    table.release("tab", 1);
    table.acquire("tab", 1);
    assert.deepEqual(table.setVisible("tab", 1, true), [
      { tabId: "tab", holderId: 2, hosted: false },
      { tabId: "tab", holderId: 1, hosted: true },
    ]);
  });

  it("hands a closed window's tabs to other holders and leaves unheld tabs open", () => {
    const table = makeTable();
    table.acquire("shared", 1);
    table.acquire("shared", 2);
    table.acquire("alone", 1);

    assert.deepEqual(table.removeHolder(1), [{ tabId: "shared", holderId: 2, hosted: true }]);
    // The unheld tab is forgotten here but not closed, so a reloaded window can remount it.
    assert.isTrue(table.acquire("alone", 1));
  });

  it.effect("does not make a window that closed while the tab was created its host", () => {
    const first = makeWindow(1);
    const second = makeWindow(2);
    const windows = [first.window, second.window];
    return Effect.gen(function* () {
      const tabHosts = yield* PreviewTabHosts.PreviewTabHosts;
      const closeFirstDuringCreate = Effect.sync(first.close);
      assert.isFalse(yield* tabHosts.acquire("tab", { id: 1 }, closeFirstDuringCreate));
      // The window still open hosts the tab, so its page loads in the background.
      assert.isTrue(yield* tabHosts.acquire("tab", { id: 2 }, Effect.void));
    }).pipe(
      Effect.provide(PreviewTabHosts.layer),
      Effect.provideService(ElectronWindow.ElectronWindow, {
        appWindows: Effect.succeed(windows),
        appWindowForSender: (sender: { readonly id: number }) =>
          Effect.succeed(
            Option.fromNullishOr(windows.find((window) => window.webContents.id === sender.id)),
          ),
      } as unknown as ElectronWindow.ElectronWindow["Service"]),
      Effect.provideService(
        PreviewManager.PreviewManager,
        {} as PreviewManager.PreviewManager["Service"],
      ),
    );
  });
});
