// oxlint-disable effecttsgo/node-builtin-import, t3code/no-global-process-runtime -- Darwin exposes synchronous, latched vnode changes through kevent64.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import { fingerprintOf, type Source } from "./snapshot.ts";

// Only one actively queried snapshot owns descriptors. No recursive watch or access to file data.
export const canWatchSources = process.platform === "darwin";
export const maxWatchDescriptors = 1_024;
const eventOnly = 0x8000 | 0x01000000 | 0x20000000; // O_EVTONLY | O_CLOEXEC | O_NOFOLLOW_ANY
const immediate = 1; // KEVENT_FLAG_IMMEDIATE

export async function watchSources(
  root: string,
  sources: readonly Source[],
  configs: readonly string[],
  signal: AbortSignal,
) {
  const descriptors: number[] = [];
  function close() {
    for (const fd of descriptors.splice(0)) NodeFS.closeSync(fd);
  }
  try {
    const { default: koffi } = await import("koffi");
    signal.throwIfAborted();
    const libc = koffi.load("/usr/lib/libSystem.B.dylib");
    const create = libc.func("int kqueue(void)");
    const kevent = libc.func(
      "int kevent64(int, const void *, int, void *, int, unsigned int, const void *)",
    );
    const statfs = libc.func("int fstatfs64(int, void *)");
    const limits = Buffer.alloc(16);
    if (libc.func("int getrlimit(int, void *)")(8, limits) !== 0) return;
    const descriptorLimit = Math.min(
      maxWatchDescriptors,
      Math.floor(Number(limits.readBigUInt64LE(0)) / 4),
    );
    if (sources.length + configs.length + 2 > descriptorLimit) return;
    const queue: number = create();
    if (queue < 0) return;
    descriptors.push(queue);
    signal.addEventListener("abort", close, { once: true });
    const fingerprints = new Map<number, string>();
    const change = Buffer.alloc(48);
    change.writeInt16LE(-4, 8); // EVFILT_VNODE
    change.writeUInt16LE(0x21, 10); // EV_ADD | EV_CLEAR; acknowledge only delivered events
    change.writeUInt32LE(0x7f, 12); // delete, write, extend, attributes, links, rename, revoke
    const output = Buffer.alloc(48);
    // APFS can report NOTE_ATTRIB without changing the file fingerprint. Validate
    // only those descriptors. A write, queue error or undrained burst needs a full check.
    function unchanged() {
      for (let i = 0; i < descriptors.length; i++) {
        const count = kevent(queue, null, 0, output, 1, immediate, null);
        if (count === 0) return true;
        if (count !== 1 || output.readUInt16LE(10) & 0xc000 || output.readUInt32LE(12) !== 8)
          return false;
        const fd = Number(output.readBigUInt64LE());
        const previous = fingerprints.get(fd);
        if (!previous || fingerprintOf(NodeFS.fstatSync(fd, { bigint: true })) !== previous)
          return false;
      }
      return false;
    }
    let invalidated = false;
    function current() {
      if (invalidated || !descriptors.length) return false;
      try {
        const now = NodeFS.lstatSync(root, { bigint: true });
        invalidated = now.dev !== dev || now.ino !== ino || !unchanged();
      } catch {
        invalidated = true;
      }
      return !invalidated;
    }
    function register(path: string, directory: boolean) {
      if (descriptors.length >= descriptorLimit) throw new Error("watch-limit");
      const fd = NodeFS.openSync(path, eventOnly | (directory ? NodeFS.constants.O_DIRECTORY : 0));
      descriptors.push(fd);
      change.writeBigUInt64LE(BigInt(fd));
      if (kevent(queue, change, 1, null, 0, immediate, null) !== 0) throw new Error("watch-failed");
      const info = NodeFS.fstatSync(fd, { bigint: true });
      if (!directory) fingerprints.set(fd, fingerprintOf(info));
      return info;
    }
    const { dev, ino } = register(root, true);
    // Darwin statfs64 exposes f_flags and f_fstypename at offsets 64 and 72.
    const volume = Buffer.alloc(4096);
    if (
      statfs(descriptors[1], volume) !== 0 ||
      !(volume.readUInt32LE(64) & 0x1000) ||
      volume.toString("ascii", 72, 77) !== "apfs\0"
    )
      throw new Error("unsupported-volume");

    const directories = new Set([root]);
    for (const [index, source] of [...sources, ...configs.map((path) => ({ path }))].entries()) {
      if (index % 48 === 0) await NodeTimersPromises.setImmediate(undefined, { signal });
      const path = NodePath.join(root, source.path);
      if (!path.startsWith(root + NodePath.sep)) throw new Error("outside-root");
      for (let dir = NodePath.dirname(path); !directories.has(dir); dir = NodePath.dirname(dir)) {
        if (register(dir, true).dev !== dev) throw new Error("different-volume");
        directories.add(dir);
      }
      const info = register(path, false);
      if (
        info.dev !== dev ||
        !info.isFile() ||
        info.nlink !== 1n ||
        ("fingerprint" in source && fingerprintOf(info) !== source.fingerprint)
      )
        throw new Error("changed");
    }
    if (!current()) throw new Error("changed");
    return { current };
  } catch {
    signal.removeEventListener("abort", close);
    close();
    return;
  }
}
