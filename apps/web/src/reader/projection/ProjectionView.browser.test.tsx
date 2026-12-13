import "~/index.css";
import { RegistryProvider } from "@effect/atom-react";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { ProjectionPreview, ProjectionRiskBadge, ProjectionView } from "../ProjectionView";
import { narrateProjection, projectionReport, projectionRisk } from "./projectionState";

it("uses the host revision in the list and card and withholds review on a different head", async () => {
  const environmentId = EnvironmentId.make("reader-qa");
  const threadRef = { environmentId, threadId: ThreadId.make("thread") };
  const projectId = ProjectId.make("reader-project");
  const workspace = { projectId, threadRef, workspaceRoot: "/repo", draftTarget: threadRef };
  const reference = { projectId, repository: "owner/repo", number: 42 };
  const content = {
    kind: "pr-report",
    repository: reference.repository,
    pr: 42,
    base: "stale",
    head: "unverified-local-name",
  } as const;
  const head = "b".repeat(40);
  const target = {
    environmentId,
    input: { projectId, base: "main", head, mergeBase: true, ranking: true },
  };
  const detail = {
    number: 42,
    title: "Change owner",
    body: "",
    provider: "github",
    state: "open",
    baseBranch: "main",
    headSha: head,
    capabilities: { review: { verdicts: ["approve", "comment"] } },
    viewerPermissions: { verdicts: ["comment"] },
  };
  const report = {
    base: "a".repeat(40),
    head,
    level: "high",
    warnings: [],
    modules: [],
    added: [],
    removed: [],
    flows: [],
    invariants: [],
    files: [],
    weights: { invariant: 30, violation: 40, hotspot: 15, churn: 10, missingTests: 5 },
  };
  const open = vi.fn();
  const show = (revision: string) => (
    <RegistryProvider
      key={revision}
      initialValues={[
        [
          pullRequestEnvironment.detail({
            environmentId,
            input: { ...reference, allowStale: false },
          }),
          AsyncResult.success(detail),
        ],
        [projectionReport(target), AsyncResult.success({ ...report, head: revision })],
        [projectionRisk(target), AsyncResult.success("high")],
        [narrateProjection.permissionAtom(environmentId), false],
        [pullRequestEnvironment.submitReview.permissionAtom(environmentId), true],
      ]}
    >
      <ProjectionRiskBadge environmentId={environmentId} reference={reference} />
      <ProjectionPreview workspace={workspace} content={content} />
      <ProjectionView workspace={workspace} content={content} open={open} />
    </RegistryProvider>
  );
  await using screen = await render(show(head));
  await expect.element(screen.getByText(/New violations/)).toBeVisible();
  expect(screen.getByText("High risk").all()).toHaveLength(2);
  await expect.element(screen.getByLabelText("Review verdict")).not.toBeInTheDocument();
  const submit = screen.getByRole("button", { name: "Submit review" });
  await expect.element(submit).toBeDisabled();
  await screen.getByRole("textbox").fill("Please verify ownership.");
  await expect.element(submit).toBeEnabled();
  await screen.getByRole("button", { name: "Check verification coverage" }).click();
  expect(open).toHaveBeenCalledWith({
    kind: "atlas",
    view: "assurance",
    comparison: { ...content, base: report.base, head },
  });
  await screen.rerender(show("c".repeat(40)));
  await expect.element(submit).not.toBeInTheDocument();
});
