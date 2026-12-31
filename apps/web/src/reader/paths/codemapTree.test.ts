import { describe, expect, it } from "vite-plus/test";
import {
  buildCodemapBranchTree,
  collectCodemapFileTabs,
  parseAnswerSegments,
  splitPathBreadcrumb,
  subtreeContainsStep,
} from "./codemapTree";

describe("codemapTree", () => {
  it("merges shared branch path prefixes into a hierarchical call tree", () => {
    const tree = buildCodemapBranchTree([
      {
        path: ["initializeAutoUpdater()", "configure updater", "autoDownload=false"],
        refs: ["s1"],
      },
      {
        path: ["initializeAutoUpdater()", "configure updater", "autoInstallOnAppQuit=true"],
        refs: ["s2"],
      },
      {
        path: ["initializeAutoUpdater()", "registerAutoUpdaterListeners()", "on update-available"],
        refs: ["s3"],
      },
      {
        path: [
          "initializeAutoUpdater()",
          "registerAutoUpdaterListeners()",
          "on update-available",
          "startBackgroundDownload()",
        ],
        refs: ["s4"],
      },
      { path: [], refs: ["s0"] },
    ]);

    expect(tree.rootStepIds).toEqual(["s0"]);
    expect(tree.nodes).toHaveLength(1);
    const root = tree.nodes[0]!;
    expect(root.label).toBe("initializeAutoUpdater()");
    expect(root.firstStepId).toBe("s1");
    expect(root.children.map((c) => c.label)).toEqual([
      "configure updater",
      "registerAutoUpdaterListeners()",
    ]);
    const onAvailable = root.children[1]!.children[0]!;
    expect(onAvailable.label).toBe("on update-available");
    expect(onAvailable.stepIds).toEqual(["s3"]);
    expect(onAvailable.children[0]?.label).toBe("startBackgroundDownload()");
    expect(onAvailable.children[0]?.stepIds).toEqual(["s4"]);
    expect(subtreeContainsStep(root, "s4")).toBe(true);
    expect(subtreeContainsStep(root.children[0]!, "s4")).toBe(false);
  });

  it("deduplicates codemap file tabs and disambiguates duplicate basenames", () => {
    const tabs = collectCodemapFileTabs([
      { id: "a", anchor: { path: "apps/desktop/src/index.ts" } },
      { id: "b", anchor: { path: "apps/server/src/selfupdate.go" } },
      { id: "c", anchor: { path: "apps/desktop/src/index.ts" } },
      { id: "d", anchor: { path: "apps/server/index.ts" } },
    ]);
    expect(tabs).toEqual([
      { path: "apps/desktop/src/index.ts", label: "src/index.ts", stepIds: ["a", "c"] },
      { path: "apps/server/src/selfupdate.go", label: "selfupdate.go", stepIds: ["b"] },
      { path: "apps/server/index.ts", label: "server/index.ts", stepIds: ["d"] },
    ]);
    expect(splitPathBreadcrumb("desktop-native/src/electron/auto-updater.ts")).toEqual([
      "desktop-native",
      "src",
      "electron",
      "auto-updater.ts",
    ]);
  });

  it("links inline step refs and appends unembedded refs without duplication", () => {
    const labels = new Map([
      ["s1", "1a"],
      ["s2", "1b"],
      ["s3", "2a"],
    ]);
    expect(
      parseAnswerSegments("Checks [1a] then restarts [s2].", ["s1", "s2", "s3"], labels),
    ).toEqual([
      { kind: "text", value: "Checks " },
      { kind: "ref", stepId: "s1" },
      { kind: "text", value: " then restarts " },
      { kind: "ref", stepId: "s2" },
      { kind: "text", value: "." },
      { kind: "text", value: " " },
      { kind: "ref", stepId: "s3" },
    ]);
  });
});
