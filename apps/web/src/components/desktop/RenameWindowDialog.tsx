import { T, useGT } from "gt-react";
import { useRef, useState } from "react";
import { create } from "zustand";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";

/** The window's saved name while the dialog is open; undefined while closed. */
const useRenameWindow = create<{ savedName: string | null | undefined }>(() => ({
  savedName: undefined,
}));

/** Desktop only: this window keeps the name as its title instead of the thread's. */
export const canRenameWindow = (): boolean =>
  typeof window !== "undefined" && typeof window.desktopBridge?.setWindowName === "function";

export function openRenameWindowDialog(): void {
  const bridge = window.desktopBridge;
  if (!canRenameWindow() || bridge === undefined) return;
  void bridge
    .getWindowName()
    .catch(() => null)
    .then((savedName) => useRenameWindow.setState({ savedName }));
}

function close() {
  useRenameWindow.setState({ savedName: undefined });
}

export function RenameWindowDialogHost() {
  const savedName = useRenameWindow((state) => state.savedName);
  if (savedName === undefined) return null;
  return <RenameWindowDialog savedName={savedName} />;
}

function RenameWindowDialog({ savedName }: { savedName: string | null }) {
  const gt = useGT();
  const inputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(savedName ?? "");

  const save = (next: string | null) => {
    void window.desktopBridge?.setWindowName(next).catch(() => undefined);
    close();
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : close())}>
      <DialogPopup className="max-w-md" initialFocus={inputRef}>
        <DialogHeader>
          <DialogTitle>
            <T>Rename window</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              The name replaces the open thread's title as this window's title. Leave it blank to
              follow the thread again.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <Input
            ref={inputRef}
            aria-label={gt`Window name`}
            placeholder={gt`Window name`}
            value={name}
            maxLength={200}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229)
                return;
              event.preventDefault();
              save(name);
            }}
          />
        </DialogPanel>
        <DialogFooter>
          {savedName !== null ? (
            <Button type="button" variant="outline" size="sm" onClick={() => save(null)}>
              <T>Use thread title</T>
            </Button>
          ) : null}
          <Button type="button" variant="outline" size="sm" onClick={close}>
            <T>Cancel</T>
          </Button>
          <Button type="button" size="sm" onClick={() => save(name)}>
            <T>Save</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
