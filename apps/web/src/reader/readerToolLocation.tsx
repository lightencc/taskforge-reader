import { ReaderOpenLocation, type ScopedThreadRef } from "@t3tools/contracts";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import * as Schema from "effect/Schema";
import { CodeRefChip } from "./CodeRefChip";

const isLocation = Schema.is(ReaderOpenLocation);

export function readerToolLocation(
  threadRef: ScopedThreadRef | null,
  name: string | null,
  input: unknown,
) {
  if (!threadRef || resolveT3McpToolId(name) !== "reader_open_location" || !isLocation(input))
    return null;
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
