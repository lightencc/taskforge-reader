import "~/index.css";
import { page } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../test/render";
import { createRef } from "react";
import { formatInlineContextReference } from "../lib/composerContextReferences";
import {
  ComposerPromptEditorTiptap,
  type ComposerPromptEditorHandle,
} from "../components/ComposerPromptEditorTiptap";
import { UserMessageContextReferenceChip } from "../components/chat/UserMessageContextChips";
import { buildReaderCodeRefContextRecord } from "./readerCodeRefContext";
import { withReaderRecords } from "./readerContextPresentation";

it.each(["composer", "sent"] as const)(
  "opens the selected code from the %s chip",
  async (surface) => {
    const record = buildReaderCodeRefContextRecord({
      path: "src/reader.ts",
      startLine: 42,
      endLine: 60,
      rev: { commit: "abc123456", dirtyHash: "d123" },
      symbol: "readFile",
      nodeId: "parser",
      code: "readFile(source)",
    });
    await using screen = await render(
      surface === "composer" ? (
        withReaderRecords(
          <ComposerPromptEditorTiptap
            value={formatInlineContextReference(record)}
            cursor={0}
            contextRecords={new Map()}
            skills={[]}
            disabled={false}
            placeholder=""
            onChange={vi.fn()}
            onPaste={vi.fn()}
            editorRef={createRef<ComposerPromptEditorHandle>()}
          />,
          [record],
        )
      ) : (
        <UserMessageContextReferenceChip
          record={undefined}
          reference={record}
          extension={record}
          attachment={null}
          annotationImage={null}
          onExpandImage={vi.fn()}
          onExpandVideo={vi.fn()}
          onOpenFile={vi.fn()}
        />
      ),
    );
    const chip = screen.getByRole("button", { name: /reader.ts:L42-60/ });
    await expect.element(chip).toHaveTextContent("reader.ts:L42-60 · readFile");
    await chip.click();
    const details = page.getByRole("dialog");
    for (const text of ["src/reader.ts:L42-60", "abc1234+dirty", "parser", "readFile(source)"]) {
      await expect.element(details.getByText(text, { exact: true })).toBeVisible();
    }
    expect(screen.container.querySelector('[data-context-unresolved="true"]')).toBeNull();
  },
);
