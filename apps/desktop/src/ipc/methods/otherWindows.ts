import * as Effect from "effect/Effect";

import * as ElectronWindow from "../../electron/ElectronWindow.ts";

/** Tells every other app window that the sender saved shared state. */
export const sendToOtherAppWindows = Effect.fn("desktop.ipc.sendToOtherAppWindows")(function* (
  sender: { readonly id: number } | undefined,
  channel: string,
  ...args: ReadonlyArray<unknown>
) {
  for (const window of yield* (yield* ElectronWindow.ElectronWindow).appWindows) {
    const webContents = window.webContents;
    if (webContents.isDestroyed() || webContents.id === sender?.id) continue;
    webContents.send(channel, ...args);
  }
});
