import { it as effectIt } from "@effect/vitest";
import {
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
  PreviewCaptureFailure,
  type DesktopPreviewOpenLinkEvent,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as LoopbackTunnel from "../../preview/LoopbackTunnel.ts";
import * as PreviewManager from "../../preview/Manager.ts";
import * as PreviewTabHosts from "../../preview/TabHosts.ts";
import { PREVIEW_OPEN_LINK_CHANNEL } from "../channels.ts";
import * as PreviewIpc from "./preview.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as DesktopClientSettings from "../../settings/DesktopClientSettings.ts";

const { fromPartition } = vi.hoisted(() => ({
  fromPartition: vi.fn(() => {
    throw new Error("Session can only be received when app is ready");
  }),
}));

vi.mock("electron", () => ({
  BrowserWindow: {
    getAllWindows: vi.fn(() => []),
  },
  session: {
    fromPartition,
  },
  webContents: {
    fromId: vi.fn(() => null),
  },
}));

const decodeCaptureFailure = Schema.decodeUnknownEffect(PreviewCaptureFailure);

describe("preview IPC methods", () => {
  const invokeCapture = (
    method: typeof PreviewIpc.startRecording | typeof PreviewIpc.captureScreenshot,
    manager: Partial<PreviewManager.PreviewManager["Service"]>,
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        let listener: DesktopIpc.DesktopIpcHandleListener | undefined;
        const ipc = DesktopIpc.make(
          {
            removeHandler: vi.fn(),
            handle: (_channel, registered) => {
              listener = registered;
            },
            removeAllListeners: vi.fn(),
            on: vi.fn(),
          },
          () => Effect.succeed(true),
        );
        yield* ipc.handle(method);
        return yield* Effect.promise(async () =>
          structuredClone(await listener!({ sender: { id: 7 } }, { tabId: "capture-tab" })),
        );
      }).pipe(
        Effect.provideService(
          PreviewManager.PreviewManager,
          manager as PreviewManager.PreviewManager["Service"],
        ),
        Effect.provideService(DesktopClientSettings.DesktopClientSettings, {
          get: Effect.succeedNone,
          set: () => Effect.void,
        }),
      ),
    );

  effectIt.effect.each([
    {
      cause: new Error("Current display surface not available for capture"),
      reason: "capture-unavailable",
      guidance: ["target tab", "unlocked", "display is on", "window is restored"],
    },
    {
      cause: new Cause.TimeoutError(),
      reason: "capture-timeout",
      guidance: ["timed out during capture-page"],
    },
    {
      cause: new Error("Current display surface not available for capture: private page data"),
      reason: "capture-failed",
      guidance: ["Preview capture failed during capture-page"],
    },
  ])(
    "transports a safe $reason screenshot diagnostic through registered IPC",
    ({ cause, reason, guidance }) =>
      Effect.gen(function* () {
        const result = yield* invokeCapture(PreviewIpc.captureScreenshot, {
          captureScreenshot: (tabId) =>
            Effect.fail(
              new PreviewManager.PreviewOperationError({
                operation: "captureScreenshot.capturePage",
                tabId,
                artifactPath: "/private/capture.png",
                cause,
              }),
            ),
        });
        expect(result).toEqual({
          _tag: "PreviewCaptureFailure",
          reason,
          stage: "capture-page",
        });
        const failure = yield* decodeCaptureFailure(result);
        for (const phrase of guidance) expect(failure.message).toContain(phrase);
      }),
  );

  effectIt.effect("sends a link opened in a tab's page only to the window that runs it", () =>
    Effect.gen(function* () {
      const windows = [1, 2].map((id) => ({
        webContents: { id, send: vi.fn(), isDestroyed: () => false },
      }));
      const sendAll = vi.fn(() => Effect.void);
      let openLink: ((event: DesktopPreviewOpenLinkEvent) => Effect.Effect<void>) | null = null;
      const event = { tabId: "tab", url: "https://example.com/", background: true };
      yield* Effect.gen(function* () {
        const tabHosts = yield* PreviewTabHosts.PreviewTabHosts;
        // Window 2 opened the tab, so it runs the page; window 1 shows a placeholder.
        yield* tabHosts.acquire("tab", { id: 2 }, Effect.void);
        yield* tabHosts.acquire("tab", { id: 1 }, Effect.void);
        yield* PreviewIpc.installPreviewEventForwarding();
        yield* openLink!(event);
      }).pipe(
        Effect.provide(PreviewTabHosts.layer),
        Effect.provideService(ElectronWindow.ElectronWindow, {
          appWindows: Effect.succeed(windows),
          appWindowForSender: () => Effect.succeedNone,
          sendAll,
        } as unknown as ElectronWindow.ElectronWindow["Service"]),
        Effect.provideService(PreviewManager.PreviewManager, {
          subscribeStateChanges: () => Effect.void,
          subscribeRecordingInputs: () => Effect.void,
          subscribePointerEvents: () => Effect.void,
          subscribeOpenLinks: (listener) =>
            Effect.sync(() => {
              openLink = listener;
            }),
          subscribeFindResults: () => Effect.void,
        } as Partial<
          PreviewManager.PreviewManager["Service"]
        > as PreviewManager.PreviewManager["Service"]),
        Effect.provideService(LoopbackTunnel.LoopbackTunnel, {
          subscribeForwards: () => Effect.void,
        } as Partial<
          LoopbackTunnel.LoopbackTunnel["Service"]
        > as LoopbackTunnel.LoopbackTunnel["Service"]),
        Effect.scoped,
      );
      expect(windows[1]!.webContents.send).toHaveBeenCalledWith(PREVIEW_OPEN_LINK_CHANNEL, event);
      expect(windows[0]!.webContents.send).not.toHaveBeenCalled();
      expect(sendAll).not.toHaveBeenCalledWith(PREVIEW_OPEN_LINK_CHANNEL, event);
    }),
  );

  beforeEach(() => {
    fromPartition.mockClear();
  });

  it("derives distinct partition scopes when identifiers contain the delimiter", () => {
    const first = PreviewIpc.resolvePartitionScope("a", "b::c");
    const second = PreviewIpc.resolvePartitionScope("a::b", "c");

    expect(first).toEqual({ scope: '["a","b::c"]', persistent: true, namespace: "profile" });
    expect(second).toEqual({ scope: '["a::b","c"]', persistent: true, namespace: "profile" });
    expect(first.scope).not.toBe(second.scope);
  });

  it("keeps the legacy default partition scope and incognito persistence", () => {
    expect(PreviewIpc.resolvePartitionScope("environment::legacy", undefined)).toEqual({
      scope: "environment::legacy",
      persistent: true,
    });
    expect(
      PreviewIpc.resolvePartitionScope("environment::legacy", DEFAULT_BROWSER_PROFILE_ID),
    ).toEqual({ scope: "environment::legacy", persistent: true });
    expect(
      PreviewIpc.resolvePartitionScope("environment::legacy", INCOGNITO_BROWSER_PROFILE_ID),
    ).toEqual({
      scope: '["environment::legacy","incognito"]',
      persistent: false,
      namespace: "profile",
    });
  });
});
