import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { reopenClosedView } from "../reopenClosedView";
import { useClosedViewStore } from "../closedViewStore";
import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";

const refA = scopeThreadRef(EnvironmentId.make("env"), ThreadId.make("reader-panel"));

describe("Reader tabs", () => {
  it("shares one preview slot with files and keeps the chosen range across reopening", async () => {
    const store = useRightPanelStore.getState();
    const panel = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    const target = { path: "src/create.ts", startLine: 2, endLine: 4, snippet: "old" };
    expect(panel().isOpen).toBe(false);
    store.openFile(refA, "old.ts", undefined, "preview");
    store.openReaderCodeRef(refA, target);
    expect(panel()).toMatchObject({
      isOpen: true,
      surfaces: [{ subkind: "coderef", tabMode: "preview", revealRequestId: 1 }],
    });
    store.openFile(refA, "new.ts", undefined, "preview");
    expect(panel().surfaces).toMatchObject([{ relativePath: "new.ts" }]);
    store.openReaderCodeRef(refA, target);
    store.keepSurface(refA, panel().activeSurfaceId!);
    store.openReaderCodeRef(refA, target);
    expect(panel().surfaces).toMatchObject([{ ...target, tabMode: "kept", revealRequestId: 2 }]);
    const kept = panel().surfaces[0]!;
    store.openReaderCodeRef(refA, { ...target, startLine: 1, keepTab: true });
    const other = panel().surfaces[1]!;
    store.moveSurfaces(refA, [other.id], kept.id);
    expect(panel().surfaces.map((s) => s.id)).toEqual([other.id, kept.id]);
    store.openReaderCodeRef(refA, { ...target, startLine: 3 });
    store.closeSurfacesToRight(refA, other.id);
    expect(panel().surfaces).toEqual([other, kept]);
    store.openReaderCodeRef(refA, { ...target, startLine: 3 });
    store.closeAllSurfaces(refA);
    expect(panel().surfaces).toEqual([other, kept]);
    store.closeSurface(refA, kept.id);
    const closed = useClosedViewStore.getState().entries[0]!;
    expect(closed).toMatchObject({ kind: "panel-tab", surface: kept });
    expect(
      await reopenClosedView(closed, {
        workspaceAvailable: true,
        openPreview: () => {
          throw new Error("Unexpected preview");
        },
      }),
    ).toBe(true);
    expect(panel().surfaces).toMatchObject([other, { ...target, tabMode: "kept", id: kept.id }]);
    store.closeOtherSurfaces(refA, kept.id);
    expect(panel().surfaces).toHaveLength(1);
  });
});
