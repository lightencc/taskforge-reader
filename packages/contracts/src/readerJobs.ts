import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import { AuthOrchestrationOperateScope, EnvironmentAuthorizationError } from "./auth.ts";
import { ProjectId, ThreadId } from "./baseSchemas.ts";

export const READER_JOB_METHODS = {
  startJob: "reader.startJob",
  cancelJob: "reader.cancelJob",
  retryJob: "reader.retryJob",
  getJob: "reader.getJob",
  subscribeJobs: "reader.subscribeJobs",
} as const;

export const READER_JOB_SCOPES = {
  [READER_JOB_METHODS.startJob]: AuthOrchestrationOperateScope,
  [READER_JOB_METHODS.cancelJob]: AuthOrchestrationOperateScope,
  [READER_JOB_METHODS.retryJob]: AuthOrchestrationOperateScope,
} as const;

const workspace = {
  projectId: ProjectId,
  threadId: Schema.optionalKey(ThreadId),
  workspaceRoot: Schema.NonEmptyString,
};
const target = { ...workspace, jobId: Schema.NonEmptyString };
const kind = Schema.Literals(["wiki-full", "wiki-incremental"]);
export const ReaderJobWorkspace = Schema.Struct(workspace);
export type ReaderJobWorkspace = typeof ReaderJobWorkspace.Type;
export const ReaderStartJobInput = Schema.Struct({
  ...workspace,
  kind,
  ai: Schema.optionalKey(Schema.Boolean),
});
export type ReaderStartJobInput = typeof ReaderStartJobInput.Type;
export const ReaderJobTarget = Schema.Struct(target);
export type ReaderJobTarget = typeof ReaderJobTarget.Type;
export const ReaderRetryJobInput = Schema.Struct({
  ...target,
  mode: Schema.Literals(["from-failed", "from-start", "resume"]),
});
export type ReaderRetryJobInput = typeof ReaderRetryJobInput.Type;

export const ReaderJobSnapshot = Schema.Struct({
  jobId: Schema.String,
  ai: Schema.optionalKey(Schema.Boolean),
  projectId: Schema.String,
  kind: Schema.Literals(["wiki-full", "wiki-incremental", "projection"]),
  phase: Schema.Literals(["queued", "running", "done", "failed", "cancelled", "interrupted"]),
  currentStage: Schema.String,
  currentStep: Schema.String,
  stages: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      status: Schema.Literals(["pending", "running", "done", "skipped", "warning", "failed"]),
      percent: Schema.NullOr(Schema.Number),
      detail: Schema.NullOr(Schema.String),
      error: Schema.NullOr(Schema.String),
      startedAt: Schema.optionalKey(Schema.String),
      endedAt: Schema.optionalKey(Schema.String),
    }),
  ),
  scope: Schema.optionalKey(
    Schema.Struct({ sinceCommit: Schema.String, changedFiles: Schema.Int }),
  ),
  percent: Schema.Int,
  sequence: Schema.Int,
  startedAt: Schema.String,
  endedAt: Schema.NullOr(Schema.String),
  etaSeconds: Schema.NullOr(Schema.Number),
});
export type ReaderJobSnapshot = typeof ReaderJobSnapshot.Type;

export class ReaderJobError extends Schema.TaggedError<ReaderJobError>()("ReaderJobError", {
  code: Schema.Literals(["workspace", "unavailable", "active", "storage"]),
}) {
  override get message() {
    return "The Wiki job request could not be completed.";
  }
}
const error = Schema.Union([ReaderJobError, EnvironmentAuthorizationError]);
export const readerJobRpcs = [
  Rpc.make(READER_JOB_METHODS.startJob, {
    payload: ReaderStartJobInput,
    success: ReaderJobSnapshot,
    error,
  }),
  Rpc.make(READER_JOB_METHODS.cancelJob, {
    payload: ReaderJobTarget,
    success: ReaderJobSnapshot,
    error,
  }),
  Rpc.make(READER_JOB_METHODS.retryJob, {
    payload: ReaderRetryJobInput,
    success: ReaderJobSnapshot,
    error,
  }),
  Rpc.make(READER_JOB_METHODS.getJob, {
    payload: ReaderJobTarget,
    success: ReaderJobSnapshot,
    error,
  }),
  Rpc.make(READER_JOB_METHODS.subscribeJobs, {
    payload: ReaderJobWorkspace,
    success: Schema.NullOr(ReaderJobSnapshot),
    error,
    stream: true,
  }),
] as const;
