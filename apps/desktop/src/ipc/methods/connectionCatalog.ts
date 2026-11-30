import { DesktopConnectionCatalogSaveResult } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import * as DesktopConnectionCatalogStore from "../../app/DesktopConnectionCatalogStore.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as SshOnboardingClaims from "../SshOnboardingClaims.ts";
import { sendToOtherAppWindows } from "./otherWindows.ts";

export const getConnectionCatalog = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GET_CONNECTION_CATALOG_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.ipc.connectionCatalog.get")(function* () {
    const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
    return Option.getOrNull(yield* store.get);
  }),
});

export const setConnectionCatalog = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SET_CONNECTION_CATALOG_CHANNEL,
  payload: Schema.Struct({
    catalog: Schema.String,
    previous: Schema.NullOr(Schema.String),
    sshTunnelClaim: Schema.optionalKey(Schema.String),
  }),
  result: DesktopConnectionCatalogSaveResult,
  handler: Effect.fn("desktop.ipc.connectionCatalog.set")(function* (
    { catalog, previous, sshTunnelClaim },
    event,
  ) {
    const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
    const write = store
      .set(catalog, previous)
      .pipe(
        Effect.tap((result) =>
          result === "saved"
            ? sendToOtherAppWindows(event?.sender, IpcChannels.CONNECTION_CATALOG_CHANGED_CHANNEL)
            : Effect.void,
        ),
      );
    if (sshTunnelClaim === undefined) return yield* write;
    const renderer = event === undefined ? undefined : Electron.webContents.fromId(event.sender.id);
    return renderer === undefined
      ? "unavailable"
      : yield* SshOnboardingClaims.save(renderer, sshTunnelClaim, write);
  }),
});
