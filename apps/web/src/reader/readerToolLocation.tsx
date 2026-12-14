import { ReaderOpenLocation, type ScopedThreadRef } from "@t3tools/contracts";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import * as Schema from "effect/Schema";
import type { TimelineWorkEntry } from "../components/chat/timelineRowContext";
import { CodeRefChip } from "./CodeRefChip";

const isLocation = Schema.is(ReaderOpenLocation);

export function readerToolLocation(
  threadRef: ScopedThreadRef | null,
  payload: TimelineWorkEntry["structuredPayload"],
) {
  if (!threadRef || payload?.type !== "dynamic_tool") return null;
  const { toolName, input } = payload;
  if (resolveT3McpToolId(toolName) !== "reader_open_location" || !isLocation(input)) return null;
  const { path, startLine, endLine = startLine } = input;
  const href = `./${path}#L${startLine}${endLine === startLine ? "" : `-L${endLine}`}`;
  return (
    <CodeRefChip
      threadRef={threadRef}
      codeRef={null}
      path={path}
      panelPath={path}
      startLine={startLine}
      endLine={endLine}
      href={href}
      copyMarkdown={`[${path}](${href})`}
      spoken={false}
    />
  );
}
