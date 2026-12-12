import "~/index.css";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { ProjectionReportView } from "./ProjectionReport";

it("keeps review marks on the same path after reordering and clears them on a new revision", async () => {
  const weights = { invariant: 1, violation: 1, hotspot: 1, churn: 1, missingTests: 1 };
  const files = ["auth.ts", "db.ts"].map((path) => ({
    path,
    module: "server",
    additions: 1,
    deletions: 0,
    score: 5,
    factors: weights,
  }));
  const report = {
    base: "base",
    head: "first",
    warnings: [],
    weights,
    level: "low" as const,
    modules: [],
    added: [],
    removed: [],
    invariants: [],
    flows: [],
    files,
  };
  const props = { onAsk: vi.fn(), onDiff: vi.fn(), onOptions: vi.fn(), narrative: null };
  await using screen = await render(<ProjectionReportView report={report} {...props} />);
  const mark = (name: string) => screen.getByRole("group", { name }).getByRole("checkbox");
  await mark("auth.ts").click();
  const reordered = { ...report, files: files.toReversed() };
  await screen.rerender(<ProjectionReportView report={reordered} {...props} />);
  await expect.element(mark("auth.ts")).toBeChecked();
  await expect.element(mark("db.ts")).not.toBeChecked();
  await screen.rerender(
    <ProjectionReportView report={{ ...reordered, head: "second" }} {...props} />,
  );
  await expect.element(mark("auth.ts")).not.toBeChecked();
});
