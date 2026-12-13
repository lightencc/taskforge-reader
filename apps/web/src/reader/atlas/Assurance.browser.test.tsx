import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { Assurance } from "./Assurance";
import { draftKey } from "./Assurance.logic";
import { removeLocalStorageItem } from "~/hooks/useLocalStorage";

const atlas = {
  project: "orders",
  head: "a".repeat(40),
  branch: "main",
  shallow: false,
  dirty: false,
  overview: "",
  stack: [],
  commits: 1,
  totalFiles: 0,
  sources: [],
  modules: [],
  history: [],
};
const props = { atlas, scope: "both", onSource: () => {}, onAsk: () => {}, onSave: () => {} };

it("keeps requirements and evidence synchronized when either reader panel navigates", async () => {
  const key = draftKey(JSON.stringify([props.scope, null, null]), atlas.project);
  try {
    await using screen = await render(
      <>
        <section aria-label="Center">
          <Assurance {...props} />
        </section>
        <section aria-label="Side">
          <Assurance {...props} />
        </section>
      </>,
    );
    const center = screen.getByRole("region", { name: "Center" });
    const side = screen.getByRole("region", { name: "Side" });
    const text = "提交订单 submitOrder\n取消订单 cancelOrder";
    await center.getByRole("textbox").fill(text);
    await expect.element(side.getByRole("textbox")).toHaveValue(text);
    await side.getByRole("button", { name: "Verify one by one" }).click();
    await center.getByRole("textbox", { name: "Review notes" }).fill("Confirmed with order log");
    await side.getByRole("button", { name: "Handoff" }).click();
    await center.getByRole("button", { name: "Verify", exact: true }).click();
    await expect
      .element(side.getByRole("textbox", { name: "Review notes" }))
      .toHaveValue("Confirmed with order log");
    await expect.element(center.getByRole("alert")).not.toBeInTheDocument();
  } finally {
    removeLocalStorageItem(key);
  }
});

it("reuses requirement text across PR revisions without reusing findings or losing the base and head", async () => {
  const scope = "compare";
  const comparison = { kind: "pr-report" as const, base: "b".repeat(40), head: "c".repeat(40) };
  const saved: string[] = [];
  try {
    await using main = await render(<Assurance {...props} scope={scope} />);
    await main.getByRole("textbox").fill("Retry order");
    await main.getByRole("button", { name: "Verify one by one" }).click();
    await main.getByRole("textbox", { name: "Review notes" }).fill("Old finding");
    await using pr = await render(
      <Assurance
        {...props}
        scope={scope}
        comparison={comparison}
        changedPaths={["order.ts"]}
        onSave={(_, body) => saved.push(body)}
      />,
    );
    await pr.getByRole("button", { name: "Save to memory" }).click();
    expect(saved[0]).toContain(comparison.base + " → " + comparison.head);
    const warning =
      "This comparison ends at another commit. Source suggestions use the current map. Verify against the diff.";
    await expect.element(pr.getByText(warning)).toBeVisible();
    expect(saved[0]).toContain(warning);
    expect(saved[0]).toContain("Retry order");
    expect(saved[0]).not.toContain("Old finding");
  } finally {
    for (const key of [
      [scope, null, null],
      [scope, comparison.base, comparison.head],
    ])
      removeLocalStorageItem(draftKey(JSON.stringify(key), atlas.project));
  }
});
