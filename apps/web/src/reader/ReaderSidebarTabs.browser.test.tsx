import "~/index.css";
import { EnvironmentId, ProjectId, ReaderReportRef, ThreadId } from "@t3tools/contracts";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { ContentCard } from "./ContentCard";
import { ReaderSidebarTabs } from "./ReaderSidebarTabs";
import type { ReaderNavigationProps, ReaderReportProps } from "./readerContent";

const threadRef = { environmentId: EnvironmentId.make("dev"), threadId: ThreadId.make("reading") };
const workspace = {
  threadRef,
  draftTarget: threadRef,
  projectId: ProjectId.make("reader"),
  workspaceRoot: "/reader",
};
const report = ReaderReportRef.make({ kind: "pr-report", base: "main", head: "checkout", pr: 42 });

function Changes({ open }: ReaderNavigationProps) {
  return (
    <button type="button" onClick={() => open(report)}>
      Checkout changes
    </button>
  );
}

function Report({ content, open }: ReaderReportProps) {
  return (
    <ContentCard
      typeLabel="PR"
      title={content.head}
      summary={content.base}
      preview="Order flow"
      content={content}
      open={open}
    />
  );
}

function Workspace() {
  const [selected, select] = useState<ReaderReportRef | null>(null);
  const [expanded, expand] = useState(false);
  return (
    <>
      <ReaderSidebarTabs
        workspace={workspace}
        repositoryName="Reader"
        read={() => null}
        git={Changes}
        footerNav={
          <button type="button" onClick={() => select(report)}>
            Notes
          </button>
        }
        open={(ref) => {
          if (ref.kind === "pr-report") select(ref);
        }}
      >
        <input defaultValue="Unsent question" />
      </ReaderSidebarTabs>
      {selected ? (
        <Report workspace={workspace} content={selected} open={() => expand(true)} />
      ) : null}
      {expanded ? <output>{selected?.pr}</output> : null}
    </>
  );
}

it("keeps the thread mounted and hands a fullscreen Git selection back to the center", async () => {
  await using screen = await render(<Workspace />);
  await expect.element(screen.getByRole("button", { name: "Notes" })).toBeVisible();
  const history = screen.getByRole("tab", { name: "Threads" });
  await history.click();
  const draft = screen.getByRole("textbox").element();
  await screen.getByRole("tab", { name: "Git" }).click();
  await expect.element(screen.getByRole("button", { name: "Notes" })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Maximize panel" }).click();
  await expect.element(page.getByRole("dialog")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Maximize panel" }).click();
  await page.getByRole("dialog").getByText("Checkout changes").click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await screen.getByRole("tab", { name: "Reading" }).click();
  await expect.element(screen.getByRole("button", { name: "Notes" })).toBeVisible();
  await history.click();
  expect(screen.getByRole("textbox").element()).toBe(draft);
  await screen.getByRole("button", { name: /Order flow/ }).click();
  await expect.element(screen.getByRole("status")).toHaveTextContent("42");
});

it("renders dedicated Code maps and Symbol Wiki sidebar tabs when supplied", async () => {
  await using screen = await render(
    <ReaderSidebarTabs
      workspace={workspace}
      repositoryName="Reader"
      read={() => <div>Reading body</div>}
      codemap={() => <div>Codemap panel body</div>}
      symbolWiki={() => <div>Symbol wiki panel body</div>}
      git={Changes}
      open={() => {}}
    >
      <div>Threads body</div>
    </ReaderSidebarTabs>,
  );
  await screen.getByRole("tab", { name: "Code maps" }).click();
  await expect.element(screen.getByText("Codemap panel body")).toBeVisible();
  await screen.getByRole("tab", { name: "Symbol Wiki" }).click();
  await expect.element(screen.getByText("Symbol wiki panel body")).toBeVisible();
});
