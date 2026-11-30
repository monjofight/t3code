import { describe, expect, it } from "vite-plus/test";
import { resolveWindowTitle } from "./branding.logic.ts";

describe("resolveWindowTitle", () => {
  it.each([
    [{ desktop: true }, "Fix login / T3 Code"],
    [{ desktop: false }, "Fix login / T3 Code - T3 Code (Dev)"],
    [{ desktop: true, screenReader: { threadStatus: "Working" } }, "Working: Fix login - T3 Code"],
  ])("puts the thread before its project (%o)", (options, expected) => {
    expect(
      resolveWindowTitle({
        appDisplayName: "T3 Code (Dev)",
        projectTitle: "T3 Code",
        threadTitle: "Fix login",
        ...options,
      }),
    ).toBe(expected);
  });
});
