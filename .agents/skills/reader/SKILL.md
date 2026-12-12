---
name: reader
description: Cite source code with verifiable line anchors (`path:start-end`) and validate or register anchors via T3 Code's `reader_check_anchors` MCP tool.
---

# Code Citations & Anchor Verification

When explaining, reviewing, or tracing code in T3 Code, cite exact workspace-relative file paths and 1-based line ranges so the Reader panel can open, highlight, and relocate citations as the repository evolves.

## Citation Format

- Prefer inline code or markdown links with workspace-relative paths and explicit line ranges:
  - `` `src/auth/verify.ts:42-58` ``
  - `[verifyToken](src/auth/verify.ts:42-58)` or `[verifyToken](src/auth/verify.ts#L42-L58)`
- Always read the file first; never guess line numbers or paths.
- Keep paths inside the workspace root (no `../` traversal).

## Checking & Registering Anchors

`reader_check_anchors` is a deferred T3 Code MCP tool. Discover it on demand when you want to verify multiple citations, detect stale references after edits, or attach `nodeId`/`sym` metadata to the current thread:

1. Call `tool_search` with query `"reader_check_anchors"` (or `"code anchors"`).
2. Invoke `reader_check_anchors` (directly once loaded, or via `tool_call` with `name: "reader_check_anchors"` in deferred-proxy harnesses) with:
   - `anchors`: array (up to 50) of `{ path, startLine, endLine?, commit?, snippetHash?, snippet?, sym?, nodeId?, linkIndex? }`
   - `cwd` (optional): defaults to the active thread's workspace root
   - `register` (optional, default `false`): set `true` to persist `nodeId`/`sym` metadata in Reader storage for the active thread

## Interpreting Results

Each entry in `results` returns `{ path, status, resolvedPath, resolvedRange, reason, sym, nodeId, commitUnreachable? }`:

- `exact`: anchor matches the file at the cited lines.
- `moved`: code shifted or the file was renamed; use `resolvedPath` and `resolvedRange` to update your citation.
- `changed`: the symbol or surrounding region was edited; re-read the resolved lines before citing behavior.
- `lost`: file or lines no longer exist (`resolvedRange` is `null`); re-read the workspace before citing.
