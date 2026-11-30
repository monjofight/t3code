// @effect-diagnostics nodeBuiltinImport:off - Stands in for an Electron webContents.
import { assert, describe, it } from "@effect/vitest";
import * as NodeEvents from "node:events";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { WEB_LINK_OPEN_CHANNEL } from "../ipc/channels.ts";
import * as DesktopWebLinks from "./DesktopWebLinks.ts";

const makeRenderer = (webContentsId: number) => {
  const sent: Array<string> = [];
  const webContents = Object.assign(new NodeEvents.EventEmitter(), {
    id: webContentsId,
    isDestroyed: () => false,
    send: (channel: string, url: string) => {
      if (channel === WEB_LINK_OPEN_CHANNEL) sent.push(url);
    },
  });
  const window = { webContents } as unknown as Electron.BrowserWindow;
  const reload = () =>
    webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  return { sent, window, reload, sender: { id: webContentsId } };
};

/** App windows in focus order, most recent first; `focus` reorders them. */
const makeWindows = (count: number) => {
  const renderers = Array.from({ length: count }, (_, index) => makeRenderer(index + 1));
  let order = renderers.map((renderer) => renderer.window);
  const revealed: Array<unknown> = [];
  const activated: Array<unknown> = [];
  const layer = DesktopWebLinks.layer.pipe(
    Layer.provide(
      Layer.succeed(DesktopWindow.DesktopWindow, {
        activate: Effect.sync(() => void activated.push(order[0])),
      } as unknown as DesktopWindow.DesktopWindow["Service"]),
    ),
    Layer.provide(
      Layer.succeed(
        ElectronWindow.ElectronWindow,
        ElectronWindow.ElectronWindow.of({
          main: Effect.sync(() => Option.fromNullishOr(order[0])),
          appWindows: Effect.sync(() => order),
          appWindowForSender: (sender: { readonly id: number }) =>
            Effect.sync(() =>
              Option.fromNullishOr(order.find((window) => window.webContents.id === sender.id)),
            ),
          reveal: (target: Electron.BrowserWindow) => Effect.sync(() => void revealed.push(target)),
        } as unknown as ElectronWindow.ElectronWindow["Service"]),
      ),
    ),
  );
  const focus = (window: Electron.BrowserWindow) => {
    order = [window, ...order.filter((candidate) => candidate !== window)];
  };
  const close = (window: Electron.BrowserWindow) => {
    order = order.filter((candidate) => candidate !== window);
    window.webContents.emit("destroyed");
  };
  const open = (webContentsId: number) => {
    const renderer = makeRenderer(webContentsId);
    order = [renderer.window, ...order];
    return renderer;
  };
  return { renderers, revealed, activated, layer, focus, close, open };
};

const makeWindow = () => {
  const { renderers, revealed, activated, layer, close, open } = makeWindows(1);
  const [renderer] = renderers;
  if (renderer === undefined) throw new Error("expected one renderer");
  return { ...renderer, revealed, activated, layer, close, open };
};

describe("DesktopWebLinks", () => {
  it.effect("holds links until the renderer listens, then delivers them in order", () => {
    const { sent, revealed, activated, layer, sender } = makeWindow();
    return Effect.gen(function* () {
      const webLinks = yield* DesktopWebLinks.DesktopWebLinks;
      yield* webLinks.receive("https://example.com/first");
      yield* webLinks.receive("https://example.com/second");
      assert.deepStrictEqual(sent, []);

      yield* webLinks.setRendererReady(true, sender);
      assert.deepStrictEqual(sent, ["https://example.com/first", "https://example.com/second"]);
      assert.strictEqual(revealed.length, 1);

      yield* webLinks.receive("https://example.com/third");
      assert.deepStrictEqual(sent.at(-1), "https://example.com/third");

      yield* webLinks.setRendererReady(false, sender);
      yield* webLinks.receive("https://example.com/fourth");
      assert.strictEqual(sent.length, 3);
      assert.strictEqual(revealed.length, 2);
      assert.strictEqual(activated.length, 0);
    }).pipe(Effect.provide(layer));
  });

  it.effect("holds links that arrive while the web app reloads until it listens again", () => {
    const { sent, layer, reload, sender } = makeWindow();
    return Effect.gen(function* () {
      const webLinks = yield* DesktopWebLinks.DesktopWebLinks;
      yield* webLinks.setRendererReady(true, sender);
      reload();
      yield* webLinks.receive("https://example.com/during-reload");
      assert.deepStrictEqual(sent, []);

      yield* webLinks.setRendererReady(true, sender);
      assert.deepStrictEqual(sent, ["https://example.com/during-reload"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("asks for a window when a link arrives after every window closed", () => {
    const { window, sender, activated, layer, close, open } = makeWindow();
    return Effect.gen(function* () {
      const webLinks = yield* DesktopWebLinks.DesktopWebLinks;
      close(window);
      yield* webLinks.receive("https://example.com/at-launch");
      assert.strictEqual(activated.length, 0);

      const reopened = open(sender.id + 1);
      yield* webLinks.setRendererReady(true, reopened.sender);
      assert.deepStrictEqual(reopened.sent, ["https://example.com/at-launch"]);

      close(reopened.window);
      yield* webLinks.receive("https://example.com/after-close");
      assert.deepStrictEqual(reopened.sent, ["https://example.com/at-launch"]);
      assert.strictEqual(activated.length, 1);

      const another = open(sender.id + 2);
      yield* webLinks.setRendererReady(true, another.sender);
      assert.deepStrictEqual(another.sent, ["https://example.com/after-close"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("opens links in the most recently focused window that listens", () => {
    const { renderers, revealed, layer, focus } = makeWindows(2);
    const [first, second] = renderers;
    if (first === undefined || second === undefined) throw new Error("expected two renderers");
    return Effect.gen(function* () {
      const webLinks = yield* DesktopWebLinks.DesktopWebLinks;
      yield* webLinks.setRendererReady(true, first.sender);
      yield* webLinks.setRendererReady(true, second.sender);

      focus(second.window);
      yield* webLinks.receive("https://example.com/to-second");
      assert.deepStrictEqual(second.sent, ["https://example.com/to-second"]);
      assert.deepStrictEqual(first.sent, []);
      assert.strictEqual(revealed.at(-1), second.window);

      second.reload();
      yield* webLinks.receive("https://example.com/to-first");
      assert.deepStrictEqual(first.sent, ["https://example.com/to-first"]);
    }).pipe(Effect.provide(layer));
  });
});
