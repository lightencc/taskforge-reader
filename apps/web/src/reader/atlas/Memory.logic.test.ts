import { expect, it } from "vite-plus/test";
import type { AtlasMemory } from "./atlasTypes";
import { memoryVersions } from "./Memory.logic";

it("keeps the original private note accessible when its shared copy changes", () => {
  const note: AtlasMemory = {
    id: "a",
    title: "Recovery",
    body: "original",
    kind: "topic",
    head: "a".repeat(40),
    createdAt: 1,
  };
  const update = { ...note, id: "b", createdAt: 2, body: "revision" };
  const identical = { ...note };
  const synced = memoryVersions([note, update], [identical]);
  expect(synced.records).toEqual([update, identical]);
  expect(synced.local.has(identical)).toBe(true);
  const changed = { ...note, body: "edited in repository" };
  const divergent = memoryVersions([note, update], [changed]);
  expect(divergent.records).toEqual([update, note, changed]);
  expect(divergent.local.has(changed)).toBe(false);
});
