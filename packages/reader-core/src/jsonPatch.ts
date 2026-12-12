import type { JsonValue, JsonPatchOperation } from "./types.ts";

const forbidden = new Set(["__proto__", "constructor", "prototype"]);
function pointer(path: string) {
  if (path === "") return [];
  if (!path.startsWith("/") || /~(?![01])/.test(path)) throw new TypeError("Invalid JSON pointer");
  const parts = path
    .slice(1)
    .split("/")
    .map((s) => s.replaceAll("~1", "/").replaceAll("~0", "~"));
  if (parts.some((s) => forbidden.has(s))) throw new TypeError("Unsafe JSON pointer");
  return parts;
}
function json(value: unknown, seen = new Set<object>()): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || seen.has(value)) return false;
  if (
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) !== Object.prototype &&
    Object.getPrototypeOf(value) !== null
  )
    return false;
  seen.add(value);
  const ok = Object.entries(value).every(([key, v]) => !forbidden.has(key) && json(v, seen));
  seen.delete(value);
  return ok;
}
export function validateJsonPatch(input: unknown): input is readonly JsonPatchOperation[] {
  if (!Array.isArray(input)) return false;
  try {
    return input.every((op: unknown) => {
      if (
        !op ||
        typeof op !== "object" ||
        !("op" in op) ||
        !("path" in op) ||
        typeof op.path !== "string"
      )
        return false;
      pointer(op.path);
      switch (op.op) {
        case "remove":
          return true;
        case "test":
        case "add":
        case "replace":
          return Object.hasOwn(op, "value") && "value" in op && json(op.value);
        case "move":
        case "copy":
          if (!("from" in op) || typeof op.from !== "string") return false;
          pointer(op.from);
          return op.op !== "move" || !op.path.startsWith(op.from + "/");
        default:
          return false;
      }
    });
  } catch {
    return false;
  }
}
function index(key: string, length: number, adding = false) {
  if (adding && key === "-") return length;
  if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= (adding ? length + 1 : length))
    throw new RangeError("Invalid patch index");
  return Number(key);
}
function object(value: JsonValue | undefined) {
  if (value === null || typeof value !== "object") throw new TypeError("Missing patch container");
  return value;
}
function get(root: JsonValue | undefined, parts: readonly string[]): JsonValue {
  let value = root;
  for (const key of parts) {
    const parent = object(value);
    if (!Object.hasOwn(parent, key)) throw new TypeError("Missing patch member");
    value = Array.isArray(parent) ? parent[index(key, parent.length)] : parent[key];
  }
  if (value === undefined) throw new TypeError("Missing patch target");
  return value;
}
function equal(a: JsonValue, b: JsonValue): boolean {
  if (a === b) return true;
  if (
    a === null ||
    b === null ||
    typeof a !== "object" ||
    typeof b !== "object" ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false;
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(([k, v]) => Object.hasOwn(b, k) && equal(v, get(b, [k])))
  );
}
export function applyJsonPatch(
  target: JsonValue,
  operations: readonly JsonPatchOperation[],
): JsonValue | undefined {
  if (!json(target) || !validateJsonPatch(operations))
    throw new TypeError("Invalid patch or target");
  let root: JsonValue | undefined = structuredClone(target);
  function write(parts: string[], value: JsonValue | undefined, add: boolean) {
    const key = parts.pop();
    if (key === undefined) {
      root = value;
      return;
    }
    const parent = object(get(root, parts));
    if (Array.isArray(parent)) {
      const i = index(key, parent.length, add);
      if (value === undefined) parent.splice(i, 1);
      else parent.splice(i, add ? 0 : 1, value);
    } else {
      if (!add && !Object.hasOwn(parent, key)) throw new TypeError("Missing patch member");
      if (value === undefined) delete parent[key];
      else parent[key] = value;
    }
  }
  for (const op of operations) {
    const path = pointer(op.path);
    switch (op.op) {
      case "test":
        if (!equal(get(root, path), op.value)) throw new TypeError("Patch test failed");
        break;
      case "remove":
        get(root, path);
        write(path, undefined, false);
        break;
      case "add":
      case "replace":
        if (op.op === "replace") get(root, path);
        write(path, structuredClone(op.value), op.op === "add");
        break;
      case "move":
      case "copy": {
        const from = pointer(op.from);
        const value = get(root, from);
        if (op.op === "move") write(from, undefined, false);
        write(path, op.op === "move" ? value : structuredClone(value), true);
        break;
      }
    }
  }
  return root;
}
