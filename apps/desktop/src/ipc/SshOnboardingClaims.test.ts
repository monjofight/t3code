import * as NodeEvents from "node:events";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import * as Claims from "./SshOnboardingClaims.ts";

function openRenderer() {
  const events = new NodeEvents.EventEmitter();
  const renderer = Object.assign(events, {
    isDestroyed: () => false,
  }) as unknown as Parameters<typeof Claims.watchDocument>[0];
  return {
    renderer,
    startReload: () =>
      events.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false }),
    reload: () => events.emit("did-navigate"),
  };
}

describe("desktop SSH onboarding claims", () => {
  it.effect.each(["before", "after"] as const)(
    "releases the claim when setup completes %s a reload",
    (order) =>
      Effect.gen(function* () {
        const { renderer, reload } = openRenderer();
        const document = Claims.watchDocument(renderer);
        const settled = yield* Deferred.make<boolean>();
        const track = Claims.track(renderer, document, "claim", (retain) =>
          Deferred.succeed(settled, retain).pipe(Effect.asVoid),
        );
        if (order === "before") yield* track;
        reload();
        if (order === "after") yield* track;
        expect(yield* Deferred.await(settled)).toBe(false);
      }),
  );

  it.effect("releases setup requested by the old document between reload start and commit", () =>
    Effect.gen(function* () {
      const { renderer, startReload, reload } = openRenderer();
      startReload();
      const oldDocument = Claims.watchDocument(renderer);
      reload();
      const replacementDocument = Claims.watchDocument(renderer);

      const settled = yield* Deferred.make<boolean>();
      yield* Claims.track(renderer, oldDocument, "old-claim", (retain) =>
        Deferred.succeed(settled, retain).pipe(Effect.asVoid),
      );
      expect(yield* Deferred.isDone(settled)).toBe(true);
      expect(yield* Deferred.await(settled)).toBe(false);

      yield* Claims.track(renderer, replacementDocument, "new-claim", () => Effect.void);
      expect(yield* Claims.save(renderer, "new-claim", Effect.succeed("saved" as const))).toBe(
        "saved",
      );
    }),
  );

  it.effect.each([
    ["saved", true],
    ["unavailable", false],
    ["stale", false],
  ] as const)("settles an in-flight %s write after reload", ([stored, retained]) =>
    Effect.gen(function* () {
      const { renderer, reload } = openRenderer();
      const document = Claims.watchDocument(renderer);
      const settled = yield* Deferred.make<boolean>();
      yield* Claims.track(renderer, document, "claim", (retain) =>
        Deferred.succeed(settled, retain).pipe(Effect.asVoid),
      );
      const started = yield* Deferred.make<void>();
      const result = yield* Deferred.make<typeof stored>();
      const write = yield* Effect.forkChild(
        Claims.save(
          renderer,
          "claim",
          Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(result))),
        ),
      );

      yield* Deferred.await(started);
      reload();
      expect(yield* Deferred.isDone(settled)).toBe(false);
      yield* Deferred.succeed(result, stored);
      expect(yield* Fiber.join(write)).toBe(stored);
      expect(yield* Deferred.await(settled)).toBe(retained);
    }),
  );

  it.effect("keeps the claim for a retry when another window saved first", () =>
    Effect.gen(function* () {
      const { renderer } = openRenderer();
      const document = Claims.watchDocument(renderer);
      const settled = yield* Deferred.make<boolean>();
      yield* Claims.track(renderer, document, "claim", (retain) =>
        Deferred.succeed(settled, retain).pipe(Effect.asVoid),
      );

      expect(yield* Claims.save(renderer, "claim", Effect.succeed("stale" as const))).toBe("stale");
      expect(yield* Deferred.isDone(settled)).toBe(false);
      expect(yield* Claims.save(renderer, "claim", Effect.succeed("saved" as const))).toBe("saved");
      expect(yield* Deferred.await(settled)).toBe(true);
    }),
  );
});
