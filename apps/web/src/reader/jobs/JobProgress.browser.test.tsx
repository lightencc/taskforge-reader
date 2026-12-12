import "~/index.css";
import { indexQuery, target } from "../model/model";
import { EnvironmentId, ProjectId, ThreadId, type ReaderJobSnapshot } from "@t3tools/contracts";
import { RegistryContext } from "@effect/atom-react";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { JobProgressBadge, JobProgressPreview, JobProgressView } from "./index";

import { jobSubscription, startJob, retryJob } from "./jobState";

it("shares one live job and opens review after finishing in the background", async () => {
  const threadRef = { environmentId: EnvironmentId.make("test"), threadId: ThreadId.make("t") };
  const workspace = {
    projectId: ProjectId.make("p"),
    workspaceRoot: "/repo",
    threadRef,
    draftTarget: threadRef,
  };
  const open = vi.fn();
  const job: ReaderJobSnapshot = {
    projectId: workspace.projectId,
    jobId: "job",
    kind: "wiki-full",
    phase: "running",
    sequence: 2,
    percent: 12,
    startedAt: "2026-01-01T00:00:00Z",
    endedAt: null,
    etaSeconds: null,
    currentStage: "scan",
    currentStep: "3/8",
    stages: [{ id: "scan", status: "running", detail: "3/8", percent: 37, error: null }],
  };
  const subscription = jobSubscription({
    environmentId: threadRef.environmentId,
    input: {
      projectId: workspace.projectId,
      workspaceRoot: workspace.workspaceRoot,
      threadId: threadRef.threadId,
    },
  });
  const pageIndex = indexQuery(target(workspace));
  const registry = AtomRegistry.make({
    initialValues: [
      [subscription, AsyncResult.success(job), { skipInitialRun: true }],
      [startJob.permissionAtom(threadRef.environmentId), false, { skipInitialRun: true }],
      [retryJob.permissionAtom(threadRef.environmentId), false, { skipInitialRun: true }],
    ],
  });
  using _dispose = { [Symbol.dispose]: () => registry.dispose() };
  using _mounted = { [Symbol.dispose]: registry.mount(subscription) };
  await using screen = await render(
    <RegistryContext value={registry}>
      <JobProgressBadge workspace={workspace} open={open} />
      <JobProgressPreview workspace={workspace} jobId={job.jobId} open={open} />
      <JobProgressView workspace={workspace} jobId={job.jobId} open={open} />
    </RegistryContext>,
    { locale: "zh" },
  );
  await vi.waitFor(() =>
    expect(
      screen.container.querySelectorAll('[role="progressbar"][aria-valuenow="12"]'),
      screen.container.textContent ?? "",
    ).toHaveLength(3),
  );
  await userEvent.click(screen.getByRole("button", { name: "后台运行" }));
  await expect.element(screen.getByRole("list")).not.toBeInTheDocument();
  await act(() =>
    registry.ensureNode(subscription).setInitialValue(
      AsyncResult.success({
        ...job,
        phase: "done",
        sequence: 3,
        percent: 100,
        stages: [{ ...job.stages[0]!, status: "done", detail: "8" }],
      }),
    ),
  );
  await vi.waitFor(() =>
    expect(
      screen.container.querySelectorAll('[role="progressbar"][aria-valuenow="100"]'),
    ).toHaveLength(3),
  );
  await act(() =>
    registry.ensureNode(pageIndex).setInitialValue(
      AsyncResult.success({
        project: "Fixture",
        branch: "main",
        snapshot: "one",
        modules: [],
        edges: [],
        hotspots: [],
        temporalCouplings: [],
        historyDisabled: true,
        nodes: [
          {
            kind: "overview" as const,
            title: "Overview",
            id: "overview",
            status: "draft" as const,
            summary: "Read this",
            steps: [],
            preview: "",
            aliases: [],
          },
        ],
      }),
    ),
  );
  expect(screen.container.textContent).toContain("阅读总览");
  await userEvent.click(screen.getByRole("button", { name: "阅读总览", exact: true }));
  expect(open).toHaveBeenCalledWith({ kind: "wiki-page", nodeId: "overview" });
  await userEvent.click(screen.getByRole("button", { name: "查看待确认清单", exact: true }));
  expect(open).toHaveBeenCalledWith({ kind: "review" });
});
