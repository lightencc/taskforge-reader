import type { AtlasMemory } from "./atlasTypes";

export function memoryVersions(items: readonly AtlasMemory[], shared: readonly AtlasMemory[]) {
  const archive = new Map(shared.map((entry) => [entry.id, entry]));
  const local = new Set<AtlasMemory>();
  for (const item of items) {
    const copy = archive.get(item.id);
    const different =
      !copy ||
      copy.body !== item.body ||
      copy.title !== item.title ||
      copy.kind !== item.kind ||
      copy.path !== item.path ||
      copy.head !== item.head ||
      copy.createdAt !== item.createdAt;
    local.add(different ? item : copy);
  }
  return {
    local,
    archive,
    records: [...new Set([...local, ...shared])].sort((a, b) => b.createdAt - a.createdAt),
  };
}
