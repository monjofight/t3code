import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

// This window and the other window share one localStorage; the store reads it at import.
const sharedStorage = vi.hoisted(() => {
  const values = new Map<string, string>();
  const storage = {
    /** Runs once right after the next read, as if another window saved just then. */
    afterNextRead: null as (() => void) | null,
    getItem: (key: string) => {
      const value = values.get(key) ?? null;
      const afterRead = storage.afterNextRead;
      storage.afterNextRead = null;
      afterRead?.();
      return value;
    },
    /** Keys whose writes fail, as when the origin's storage quota is full. */
    full: null as ((key: string) => boolean) | null,
    setItem: (key: string, value: string) => {
      if (storage.full?.(key)) throw new DOMException("Quota exceeded", "QuotaExceededError");
      values.set(key, value);
    },
    removeItem: (key: string) => void values.delete(key),
    keys: () => [...values.keys()],
  };
  const windowStub = new EventTarget() as EventTarget & { localStorage: typeof storage };
  windowStub.localStorage = storage;
  globalThis.localStorage = storage as unknown as Storage;
  globalThis.window = windowStub as unknown as Window & typeof globalThis;
  return storage;
});

import { modelReconciliationHarness } from "../test/modelReconciliationHarness";
import {
  COMPOSER_DRAFT_STORAGE_KEY,
  composerModelPickMark,
  takeOverComposerModelPick,
  useComposerDraftStore,
} from "./composerDraftStore";

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const thread = (id: string) => scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(id));
const threadA = thread("thread-a");
const threadB = thread("thread-b");
const keyA = scopedThreadKey(threadA);
const keyB = scopedThreadKey(threadB);

type Revision = { at: number; by: string };
type SavedDraft = {
  prompt: string;
  activeProvider?: string | null;
  modelSelectionByProvider?: Partial<Record<string, { model: string }>>;
};
type SavedDrafts = {
  state: {
    draftsByThreadKey: Record<string, SavedDraft>;
    changedAt?: Record<string, Revision>;
  };
  version: number;
};

function readSave(): SavedDrafts {
  return JSON.parse(sharedStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)!) as SavedDrafts;
}

function dispatchStorageEvent(newValue: string) {
  const event = Object.assign(new Event("storage"), {
    key: COMPOSER_DRAFT_STORAGE_KEY,
    newValue,
    storageArea: sharedStorage,
  });
  window.dispatchEvent(event);
}

// Later than any change this window makes during the test.
const LATER_CHANGE: Revision = { at: Date.UTC(2100, 0, 1), by: "other-window" };

/** Changes a draft in `saved` as another window would, with that window's revision. */
function editSave(saved: SavedDrafts, threadKey: string, prompt: string, revision: Revision) {
  saved.state.draftsByThreadKey[threadKey] = {
    ...saved.state.draftsByThreadKey[threadKey]!,
    prompt,
  };
  saved.state.changedAt = { ...saved.state.changedAt, [`thread:${threadKey}`]: revision };
  return JSON.stringify(saved);
}

/** Another window changes a draft in `saved` and writes the document. */
function saveFromOtherWindow(
  saved: SavedDrafts,
  threadKey: string,
  prompt: string,
  revision = LATER_CHANGE,
) {
  const raw = editSave(saved, threadKey, prompt, revision);
  sharedStorage.setItem(COMPOSER_DRAFT_STORAGE_KEY, raw);
  dispatchStorageEvent(raw);
}

function unreadableCopies() {
  return sharedStorage
    .keys()
    .filter((key) => key.startsWith(`${COMPOSER_DRAFT_STORAGE_KEY}:unreadable:`))
    .map((key) => sharedStorage.getItem(key));
}

function flushSaves() {
  vi.runAllTimers();
}

function promptOf(threadKey: string) {
  return useComposerDraftStore.getState().draftsByThreadKey[threadKey]?.prompt;
}

describe("composerDraftStore across windows", () => {
  it("keeps unsaved text and live files when another window saves", () => {
    vi.useFakeTimers();
    try {
      const store = useComposerDraftStore.getState();
      const file = new File(["report"], "report.pdf", { type: "application/pdf" });
      store.setPrompt(threadA, "saved in A");
      store.addFiles(threadA, [
        { type: "file", id: "file-1", name: file.name, mimeType: file.type, sizeBytes: 6, file },
      ]);
      store.setPrompt(threadB, "saved in B");
      flushSaves();

      // Not saved yet: the other window's save must not replace it.
      store.setPrompt(threadB, "typing in B");
      saveFromOtherWindow(readSave(), keyA, "edited elsewhere");

      const drafts = useComposerDraftStore.getState().draftsByThreadKey;
      expect(drafts[keyA]?.prompt).toContain("edited elsewhere");
      expect(drafts[keyA]?.files[0]?.file).toBe(file);
      expect(drafts[keyB]?.prompt).toBe("typing in B");

      flushSaves();
      const saved = readSave();
      expect(saved.state.draftsByThreadKey[keyA]?.prompt).toContain("edited elsewhere");
      expect(saved.state.draftsByThreadKey[keyB]?.prompt).toBe("typing in B");
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores another window's event that is older than this window's last save", () => {
    vi.useFakeTimers();
    try {
      const threadC = thread("thread-c");
      const store = useComposerDraftStore.getState();
      store.setPrompt(threadC, "old text");
      flushSaves();
      const queuedEvent = sharedStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)!;
      store.setPrompt(threadC, "new text");
      flushSaves();

      // The event was queued before this window's save and arrives after it.
      dispatchStorageEvent(queuedEvent);

      expect(promptOf(scopedThreadKey(threadC))).toBe("new text");
    } finally {
      vi.useRealTimers();
    }
  });

  it("saves again when another window wrote over this window's save", () => {
    vi.useFakeTimers();
    try {
      const threadE = thread("thread-e");
      const threadF = thread("thread-f");
      const keyE = scopedThreadKey(threadE);
      const keyF = scopedThreadKey(threadF);
      const store = useComposerDraftStore.getState();
      store.setPrompt(threadE, "E before");
      store.setPrompt(threadF, "F before");
      flushSaves();
      // The other window reads the document, then this window saves a change to E...
      const readByOtherWindow = readSave();
      store.setPrompt(threadE, "E typed here");
      flushSaves();
      // ...and the other window writes its change to F over that save.
      saveFromOtherWindow(readByOtherWindow, keyF, "F typed there");

      expect(promptOf(keyE)).toBe("E typed here");
      expect(promptOf(keyF)).toBe("F typed there");
      flushSaves();
      const saved = readSave();
      expect(saved.state.draftsByThreadKey[keyE]?.prompt).toBe("E typed here");
      expect(saved.state.draftsByThreadKey[keyF]?.prompt).toBe("F typed there");
    } finally {
      vi.useRealTimers();
    }
  });

  it("agrees with other windows on which same-millisecond change wins", () => {
    vi.useFakeTimers();
    try {
      const threadG = thread("thread-g");
      const threadH = thread("thread-h");
      const keyG = scopedThreadKey(threadG);
      const keyH = scopedThreadKey(threadH);
      const store = useComposerDraftStore.getState();
      store.setPrompt(threadG, "G here");
      store.setPrompt(threadH, "H here");
      flushSaves();
      const saved = readSave();
      const at = saved.state.changedAt![`thread:${keyG}`]!.at;
      expect(saved.state.changedAt![`thread:${keyH}`]!.at).toBe(at);

      // Two windows change each draft in the same millisecond; window IDs order the changes.
      // "~" sorts after any window ID here and "!" before, so G goes to them and H stays here.
      editSave(saved, keyG, "G there", { at, by: "~" });
      saveFromOtherWindow(saved, keyH, "H there", { at, by: "!" });

      expect(promptOf(keyG)).toBe("G there");
      expect(promptOf(keyH)).toBe("H here");
      flushSaves();
      expect(readSave().state.draftsByThreadKey[keyG]?.prompt).toBe("G there");
      expect(readSave().state.draftsByThreadKey[keyH]?.prompt).toBe("H here");
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes revisions from the same document as the drafts when it reloads", async () => {
    const threadK = thread("thread-k");
    const keyK = scopedThreadKey(threadK);
    const before = readSave();
    const old = editSave(before, keyK, "old text", { at: 10, by: "other-window" });
    sharedStorage.setItem(COMPOSER_DRAFT_STORAGE_KEY, old);
    const newer = editSave(readSave(), keyK, "new text", { at: 20, by: "other-window" });
    // The other window saves right after this window reads the document to reload.
    sharedStorage.afterNextRead = () => sharedStorage.setItem(COMPOSER_DRAFT_STORAGE_KEY, newer);

    await useComposerDraftStore.persist.rehydrate();
    expect(promptOf(keyK)).toBe("old text");
    dispatchStorageEvent(newer);

    expect(promptOf(keyK)).toBe("new text");
  });

  it("keeps saving edits and keeps the unreadable save after a failed reload", async () => {
    vi.useFakeTimers();
    using _warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const threadM = thread("thread-m");
      const keyM = scopedThreadKey(threadM);
      sharedStorage.setItem(COMPOSER_DRAFT_STORAGE_KEY, "{not json");
      await useComposerDraftStore.persist.rehydrate();

      const store = useComposerDraftStore.getState();
      store.setPrompt(threadM, "first text");
      flushSaves();
      store.setPrompt(threadM, "first text and more");
      flushSaves();

      expect(readSave().state.draftsByThreadKey[keyM]?.prompt).toBe("first text and more");
      expect(unreadableCopies()).toContain("{not json");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not write over an unreadable save until a copy of it is kept", () => {
    vi.useFakeTimers();
    using _warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const threadN = thread("thread-n");
      const keyN = scopedThreadKey(threadN);
      sharedStorage.setItem(COMPOSER_DRAFT_STORAGE_KEY, "{unreadable drafts");
      sharedStorage.full = (key) => key.includes(":unreadable:");

      useComposerDraftStore.getState().setPrompt(threadN, "typed while storage is full");
      flushSaves();
      expect(sharedStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)).toBe("{unreadable drafts");
      expect(promptOf(keyN)).toBe("typed while storage is full");

      // Room frees up; the next save keeps the copy, then saves.
      sharedStorage.full = null;
      useComposerDraftStore.getState().setPrompt(threadN, "typed after room freed up");
      flushSaves();
      expect(unreadableCopies()).toContain("{unreadable drafts");
      expect(readSave().state.draftsByThreadKey[keyN]?.prompt).toBe("typed after room freed up");
    } finally {
      sharedStorage.full = null;
      vi.useRealTimers();
    }
  });

  it("keeps every unreadable save another window wrote, even in the same millisecond", () => {
    vi.useFakeTimers();
    try {
      const threadP = thread("thread-p");
      const sameMillisecond = Date.UTC(2030, 0, 1);
      for (const [unreadable, prompt] of [
        ['{"version":99,"state":"first newer build"}', "first"],
        ['{"version":99,"state":"second newer build"}', "second"],
      ] as const) {
        sharedStorage.setItem(COMPOSER_DRAFT_STORAGE_KEY, unreadable);
        vi.setSystemTime(sameMillisecond);
        useComposerDraftStore.getState().setPrompt(threadP, prompt);
        vi.setSystemTime(sameMillisecond - 300);
        flushSaves();
      }

      expect(unreadableCopies()).toEqual(
        expect.arrayContaining([
          '{"version":99,"state":"first newer build"}',
          '{"version":99,"state":"second newer build"}',
        ]),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not save a draft again when its attachments are already in sync", async () => {
    vi.useFakeTimers();
    try {
      const threadS = thread("thread-s");
      const keyS = scopedThreadKey(threadS);
      useComposerDraftStore.getState().setPrompt(threadS, "typed here");
      flushSaves();
      saveFromOtherWindow(readSave(), keyS, "typed there");

      // The composer runs these whenever the draft it shows is replaced.
      const store = useComposerDraftStore.getState();
      store.clearPersistedAttachments(threadS);
      await store.syncPersistedAttachments(threadS, []);
      flushSaves();

      expect(readSave().state.changedAt?.[`thread:${keyS}`]).toEqual(LATER_CHANGE);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a send's cleared draft over this window's model cleanup of its older copy", () => {
    vi.useFakeTimers();
    try {
      const threadId = ThreadId.make("thread-u");
      const threadU = thread("thread-u");
      const keyU = scopedThreadKey(threadU);
      const typedAt = Date.UTC(2031, 0, 1);
      const h = modelReconciliationHarness(ENVIRONMENT_ID, threadId);
      const pick = { ...h.model(), model: "picked-model" };
      vi.setSystemTime(typedAt - 1_000);
      useComposerDraftStore.getState().setModelSelection(threadU, pick, { explicit: true });
      flushSaves();
      saveFromOtherWindow(readSave(), keyU, "sent text", { at: typedAt, by: "other-window" });

      // The other window sends and clears its draft; its save waits out the debounce...
      const cleared = editSave(readSave(), keyU, "", { at: typedAt + 100, by: "other-window" });
      // ...while the server applies the picked model and this window drops its pick.
      vi.setSystemTime(typedAt + 150);
      h.update({ modelSelection: pick });
      sharedStorage.setItem(COMPOSER_DRAFT_STORAGE_KEY, cleared);
      dispatchStorageEvent(cleared);
      flushSaves();

      // An emptied draft may also be dropped once its pick is cleaned up.
      expect(promptOf(keyU) ?? "").toBe("");
      expect(readSave().state.draftsByThreadKey[keyU]?.prompt ?? "").toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("saves a sent draft's clear at once, before other windows react to the send", () => {
    vi.useFakeTimers();
    try {
      const threadV = thread("thread-v");
      const keyV = scopedThreadKey(threadV);
      const store = useComposerDraftStore.getState();
      store.setPrompt(threadV, "about to send");
      flushSaves();

      store.clearComposerContent(threadV);

      expect(readSave().state.draftsByThreadKey[keyV]?.prompt ?? "").toBe("");

      // A full storage quota must not throw into the send that cleared the draft.
      store.setPrompt(threadV, "sent while storage is full");
      sharedStorage.full = (key) => key === COMPOSER_DRAFT_STORAGE_KEY;
      expect(() => store.clearComposerContent(threadV)).not.toThrow();
      expect(promptOf(keyV) ?? "").toBe("");
    } finally {
      sharedStorage.full = null;
      vi.useRealTimers();
    }
  });

  it("leaves a model pick another window made for that window to release", () => {
    vi.useFakeTimers();
    try {
      const threadId = ThreadId.make("thread-x");
      const threadX = thread("thread-x");
      const keyX = scopedThreadKey(threadX);
      const h = modelReconciliationHarness(ENVIRONMENT_ID, threadId);
      const current = h.model();
      useComposerDraftStore
        .getState()
        .setModelSelection(threadX, { ...current, model: "earlier-pick" }, { explicit: true });
      flushSaves();

      // The other window picks the thread's model again while its earlier pick is still being
      // sent. Only that window knows the earlier pick is in flight.
      const markBeforeOtherPick = composerModelPickMark(threadX);
      const saved = readSave();
      const draft = saved.state.draftsByThreadKey[keyX]!;
      draft.modelSelectionByProvider = { [draft.activeProvider!]: current };
      saved.state.changedAt = { ...saved.state.changedAt, [`thread:${keyX}`]: LATER_CHANGE };
      const raw = JSON.stringify(saved);
      sharedStorage.setItem(COMPOSER_DRAFT_STORAGE_KEY, raw);
      dispatchStorageEvent(raw);
      flushSaves();

      const pickOf = (value: SavedDraft | undefined) =>
        value?.modelSelectionByProvider?.[value.activeProvider!]?.model;
      expect(pickOf(useComposerDraftStore.getState().draftsByThreadKey[keyX])).toBe(current.model);
      expect(pickOf(readSave().state.draftsByThreadKey[keyX])).toBe(current.model);

      const markAtSend = composerModelPickMark(threadX);

      // Clearing without a send leaves the pick for the other window to release.
      useComposerDraftStore.getState().clearComposerContent(threadX);
      h.flush();
      expect(pickOf(useComposerDraftStore.getState().draftsByThreadKey[keyX])).toBe(current.model);

      // A turn that read the pick before the other window's pick arrived did not send that pick.
      takeOverComposerModelPick(threadX, markBeforeOtherPick);
      h.flush();
      expect(pickOf(useComposerDraftStore.getState().draftsByThreadKey[keyX])).toBe(current.model);

      // A turn sent from this window makes the pick this window's to release, even after this
      // window edited the draft during the send.
      takeOverComposerModelPick(threadX, markAtSend);
      h.flush();
      expect(pickOf(useComposerDraftStore.getState().draftsByThreadKey[keyX])).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the record of a draft the model cleanup deleted, even when the draft was old", () => {
    vi.useFakeTimers();
    try {
      const threadId = ThreadId.make("thread-w");
      const threadW = thread("thread-w");
      const keyW = scopedThreadKey(threadW);
      const now = Date.UTC(2032, 0, 1);
      const h = modelReconciliationHarness(ENVIRONMENT_ID, threadId);
      const pick = { ...h.model(), model: "picked-model" };
      vi.setSystemTime(now - 30 * 24 * 60 * 60 * 1000);
      useComposerDraftStore.getState().setModelSelection(threadW, pick, { explicit: true });
      flushSaves();

      vi.setSystemTime(now);
      h.update({ modelSelection: pick });
      flushSaves();

      // Without the record, a window still holding the draft would save it back.
      const saved = readSave().state;
      expect(saved.draftsByThreadKey[keyW]).toBeUndefined();
      expect(saved.changedAt?.[`thread:${keyW}`]).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps an older-version tab's drafts when this window saves over its document", () => {
    vi.useFakeTimers();
    try {
      const threadQ = thread("thread-q");
      const threadR = thread("thread-r");
      const keyR = scopedThreadKey(threadR);
      useComposerDraftStore.getState().setPrompt(threadQ, "typed here");
      // Before this window saves, a tab still on the previous version writes its document.
      const older = readSave();
      older.version -= 1;
      delete older.state.changedAt;
      older.state.draftsByThreadKey[keyR] = { prompt: "typed in the older tab" };
      sharedStorage.setItem(COMPOSER_DRAFT_STORAGE_KEY, JSON.stringify(older));
      flushSaves();

      const saved = readSave().state.draftsByThreadKey;
      expect(saved[scopedThreadKey(threadQ)]?.prompt).toBe("typed here");
      expect(saved[keyR]?.prompt).toBe("typed in the older tab");
    } finally {
      vi.useRealTimers();
    }
  });
});
