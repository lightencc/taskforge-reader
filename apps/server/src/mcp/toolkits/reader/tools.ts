import {
  NonNegativeInt,
  OrchestratorMcpFailure,
  PositiveInt,
  ReaderAnchorStatus,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ReaderService from "../../../reader/ReaderService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const ReaderAnchorParam = Schema.Struct({
  path: TrimmedNonEmptyString,
  startLine: PositiveInt,
  endLine: Schema.optional(PositiveInt),
  commit: Schema.optional(TrimmedNonEmptyString),
  snippetHash: Schema.optional(TrimmedNonEmptyString),
  snippet: Schema.optional(Schema.String),
  sym: Schema.optional(TrimmedNonEmptyString),
  nodeId: Schema.optional(TrimmedNonEmptyString),
  linkIndex: Schema.optional(NonNegativeInt),
});

export const ReaderCheckAnchorsResult = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      status: ReaderAnchorStatus,
      resolvedPath: Schema.NullOr(Schema.String),
      resolvedRange: Schema.NullOr(Schema.Tuple([Schema.Int, Schema.Int])),
      reason: Schema.String,
      sym: Schema.NullOr(Schema.String),
      nodeId: Schema.NullOr(Schema.String),
      commitUnreachable: Schema.optional(Schema.Boolean),
    }),
  ),
});
export type ReaderCheckAnchorsResult = typeof ReaderCheckAnchorsResult.Type;

export const ReaderCheckAnchorsTool = Tool.make("reader_check_anchors", {
  description:
    "Check code anchors (exact/moved/changed/lost) against the workspace. Set register=true to save nodeId/sym metadata for this thread.",
  parameters: Schema.Struct({
    anchors: Schema.Array(ReaderAnchorParam).check(Schema.isMinLength(1), Schema.isMaxLength(50)),
    cwd: Schema.optional(TrimmedNonEmptyString),
    register: Schema.optional(Schema.Boolean),
  }),
  success: ReaderCheckAnchorsResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [McpInvocationContext.McpInvocationContext, ReaderService.ReaderService],
})
  .annotate(Tool.Title, "Check code anchors")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const ReaderToolkit = Toolkit.make(ReaderCheckAnchorsTool);
