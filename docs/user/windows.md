# Windows

The desktop app can show T3 Code in several windows at once, for example one per monitor or macOS
Space. Every window is live and shows its own thread. Drafts, panel layouts, settings, and browser
tabs are shared, so a thread looks the same in every window that shows it.

## Open a window

- **New window:** File → New Window, `mod+alt+shift+n`, or New window in the command palette. On
  macOS, the Dock icon's menu also has New Window; it opens on the Space you are on.
- **A thread in its own window:** right-click the thread in the sidebar and choose Open in new
  window, or use Open thread in new window in the command palette. The `thread.openInNewWindow`
  command has no default shortcut; you can [add one](./keybindings.md).

In a browser, the same actions open the web app in a new browser tab.

The windows that are open when you quit reopen at the same size, position, page, and name. macOS
reopens them all on the current Space.

## Window titles

Each window, or browser tab, is titled after the thread it shows. To give a desktop window a
name of its own, choose File → Rename Window, press `mod+alt+shift+w`, or use Rename window in
the command palette. The name stays while you switch threads; clear it, or choose Use thread
title, to follow the thread again.

## Browser tabs in several windows

A browser tab runs its page in one window at a time. Another window that shows the same tab shows
**Show here** instead; choosing it moves the page to that window and reloads it. When the window
running the page stops showing it, the page moves to a window that does.

## Connections

A connection you add or remove in one window shows in the other windows after they reload
(View → Reload).
