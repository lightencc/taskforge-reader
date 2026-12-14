import type { T3McpToolDefinition } from "./t3McpToolPresentation.ts";

export function readerTools(
  tool: (labels: T3McpToolDefinition["labels"], action: "project-read") => T3McpToolDefinition,
) {
  return {
    reader_show_card: tool(["Show", "Showing", "Showed", "reading card"], "project-read"),
    reader_open_location: tool(["Open", "Opening", "Opened", "code location"], "project-read"),
    reader_list_notes: tool(["List", "Listing", "Listed", "shared notes"], "project-read"),
    reader_start_tour: tool(["Start", "Starting", "Started", "a reading tour"], "project-read"),
    reader_check_anchors: tool(["Check", "Checking", "Checked", "code anchors"], "project-read"),
  };
}
