import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { WEB_LINK_OPEN_CHANNEL } from "../ipc/channels.ts";

export const isWebLink = (value: string) => {
  if (!URL.canParse(value)) return false;
  const { protocol } = new URL(value);
  return protocol === "http:" || protocol === "https:";
};

export const isWebPageFile = (path: string) => /\.x?html?$/i.test(path);

export class DesktopWebLinks extends Context.Service<
  DesktopWebLinks,
  {
    readonly receive: (url: string) => Effect.Effect<void>;
    /** Each app window reports its own renderer; links open in the most recently focused one. */
    readonly setRendererReady: (
      ready: boolean,
      sender: { readonly id: number },
    ) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/app/DesktopWebLinks") {}

const make = Effect.gen(function* () {
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const pending: Array<string> = [];
  // Listening renderers by webContents id, each with its listener cleanup.
  const listening = new Map<number, () => void>();
  let rendererHasListened = false;

  const stopListening = (webContentsId: number) => {
    listening.get(webContentsId)?.();
    listening.delete(webContentsId);
  };

  const flush = Effect.gen(function* () {
    if (listening.size === 0 || pending.length === 0) return;
    const target = (yield* electronWindow.appWindows).find(
      (window) => listening.has(window.webContents.id) && !window.webContents.isDestroyed(),
    );
    if (target === undefined) return;
    for (const url of pending.splice(0)) target.webContents.send(WEB_LINK_OPEN_CHANNEL, url);
    yield* electronWindow.reveal(target).pipe(Effect.ignore);
  });

  const startListening = Effect.fn("DesktopWebLinks.startListening")(function* (sender: {
    readonly id: number;
  }) {
    const window = yield* electronWindow.appWindowForSender(sender);
    if (Option.isNone(window) || window.value.webContents.isDestroyed()) return;
    const webContents = window.value.webContents;
    const webContentsId = webContents.id;
    if (listening.has(webContentsId)) return;
    const stop = () => stopListening(webContentsId);
    rendererHasListened = true;
    const onNavigation = (
      event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
    ) => {
      if (event.isMainFrame && !event.isSameDocument) stop();
    };
    webContents.on("did-start-navigation", onNavigation);
    webContents.on("render-process-gone", stop);
    webContents.once("destroyed", stop);
    listening.set(webContentsId, () => {
      webContents.removeListener("did-start-navigation", onNavigation);
      webContents.removeListener("render-process-gone", stop);
      webContents.removeListener("destroyed", stop);
    });
  });

  return DesktopWebLinks.of({
    receive: Effect.fn("DesktopWebLinks.receive")(function* (url) {
      pending.push(url);
      yield* flush;
      if (!rendererHasListened || Option.isSome(yield* electronWindow.main)) return;
      // macOS fires `activate` only on reopen, not when a link opens the app.
      yield* desktopWindow.activate.pipe(Effect.ignore);
    }),
    setRendererReady: Effect.fn("DesktopWebLinks.setRendererReady")(function (ready, sender) {
      return ready ? startListening(sender) : Effect.sync(() => stopListening(sender.id));
    }, Effect.andThen(flush)),
  });
});

export const layer = Layer.effect(DesktopWebLinks, make);
