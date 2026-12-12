import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import {
  READER_JOB_METHODS,
  type ProjectId,
  type ReaderJobSnapshot,
  type ReaderJobWorkspace,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Stream from "effect/Stream";
import type { ComposerThreadTarget } from "~/composerDraftStore";
import { connectionAtomRuntime } from "~/connection/runtime";
import { useEnvironmentQuery } from "~/state/query";

export interface JobProps {
  workspace: {
    threadRef: ScopedThreadRef;
    projectId: ProjectId;
    workspaceRoot: string;
    draftTarget: ComposerThreadTarget;
  };
  open: (
    ref:
      | { kind: "job"; jobId: string }
      | { kind: "review" }
      | { kind: "wiki-page"; nodeId: string },
  ) => void;
}

export const startJob = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "reader:start-job",
  tag: READER_JOB_METHODS.startJob,
});
export const cancelJob = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "reader:cancel-job",
  tag: READER_JOB_METHODS.cancelJob,
});
export const retryJob = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "reader:retry-job",
  tag: READER_JOB_METHODS.retryJob,
});

function jobUpdates<E, R>(stream: Stream.Stream<ReaderJobSnapshot | null, E, R>) {
  return stream.pipe(
    Stream.rechunk(1),
    Stream.scan(
      (): ReaderJobSnapshot | null => null,
      (previous, next) =>
        previous && next && previous.jobId === next.jobId && previous.sequence >= next.sequence
          ? previous
          : next,
    ),
    Stream.drop(1),
    Stream.changesWith((a, b) => a === b),
  );
}

export const jobSubscription = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "reader:subscribe-jobs",
  tag: READER_JOB_METHODS.subscribeJobs,
  idleTtlMs: 0,
  transform: jobUpdates,
});
const history = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "reader:get-job",
  tag: READER_JOB_METHODS.getJob,
});

export function useJob(workspace: JobProps["workspace"], jobId?: string) {
  const { projectId, threadRef, workspaceRoot, draftTarget } = workspace;
  const { environmentId } = threadRef;
  const input: ReaderJobWorkspace = {
    projectId,
    workspaceRoot,
    ...(typeof draftTarget === "string" ? {} : { threadId: threadRef.threadId }),
  };
  const live = useEnvironmentQuery(jobSubscription({ environmentId, input }));
  const historical = jobId !== undefined && jobId !== live.data?.jobId;
  const saved = useEnvironmentQuery(
    historical && live.isSuccess ? history({ environmentId, input: { ...input, jobId } }) : null,
  );
  return {
    input,
    environmentId,
    job: historical ? saved.data : live.data,
    historical,
    ready: live.isSuccess,
    error: live.error ?? saved.error,
  };
}
