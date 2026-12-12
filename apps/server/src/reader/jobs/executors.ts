// oxlint-disable effecttsgo/node-builtin-import -- Node child process adapter for the synchronous M1 analyzer.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeURL from "node:url";
import type { ReaderSqliteStore, StageExecutors } from "@taskforge-reader/mcp";
import type { Publication, StageSummary } from "./worker.ts";

export const readerWorkerEntry = NodeURL.fileURLToPath(
  new URL(import.meta.url.endsWith(".ts") ? "../../bin.ts" : "./bin.mjs", import.meta.url),
);

export function makeExecutors(
  host: {
    executable: string;
    isExecutable: boolean;
    environment: NodeJS.ProcessEnv;
    homeDir: string;
  },
  store: ReaderSqliteStore,
): StageExecutors {
  const execute: StageExecutors[string] = ({ snapshot, signal, repoRoot, progress }) => {
    const { jobId, currentStage: stage } = snapshot;
    if (stage !== "changes" && snapshot.scope?.changedFiles === 0) return { status: "skipped" };
    if (stage === "behavior") return { status: "skipped", detail: "model" };
    return new Promise((resolve, reject) => {
      const worker = NodeChildProcess.spawn(
        host.executable,
        [
          ...(host.isExecutable ? [] : [readerWorkerEntry]),
          "__reader-job",
          host.homeDir,
          jobId,
          String(snapshot.sequence),
        ],
        {
          signal,
          windowsHide: true,
          stdio: ["ignore", "pipe", "ignore"],
          env: {
            ...host.environment,
            ELECTRON_RUN_AS_NODE: "1",
            GIT_CEILING_DIRECTORIES: NodePath.dirname(repoRoot),
            GIT_NO_LAZY_FETCH: "1",
          },
        },
      );
      const failed = () => reject(new Error("analysis"));
      let result: StageSummary | undefined;
      NodeReadline.createInterface({ input: worker.stdout }).on("line", (line) => {
        try {
          const message: StageSummary | { processed: number; total: number } = JSON.parse(line);
          if ("processed" in message) {
            progress(
              Math.floor((100 * message.processed) / message.total),
              `${message.processed}/${message.total}`,
            );
          } else result = message;
        } catch {
          failed();
          worker.kill();
        }
      });
      worker.once("error", failed);
      worker.once("close", (code) => {
        if (code || !result || signal.aborted) return failed();
        if (result.error) return reject(new Error(result.error));
        if (stage !== "pending-confirm" && stage !== "review") return resolve(result);
        resolve({
          ...result,
          // Publish only together with the terminal snapshot. An aborted worker cannot publish drafts.
          commit: () => {
            const output: Publication = JSON.parse(
              String(store.getStage(jobId, "data:" + stage)?.result_json),
            );
            for (const id of output.remove) store.deleteDraft(repoRoot, id);
            const byPage = Map.groupBy(output.report.violations, (v) => v.pageId);
            for (const page of output.pages) {
              const violations = [...(byPage.get(null) ?? []), ...(byPage.get(page.id) ?? [])];
              store.saveDraft(repoRoot, page, {
                passed: !violations.length,
                violations,
                rules: output.report.rules.map((r) => ({
                  ...r,
                  passed: !violations.some((v) => v.rule === r.rule),
                })),
              });
            }
            for (const anchor of output.anchors)
              store.registerAnchor(repoRoot, anchor, anchor.rev.commit, anchor.status);
          },
        });
      });
    });
  };
  return Object.fromEntries(
    [
      "scan",
      "changes",
      "dependencies",
      "hotspots",
      "intent",
      "structure",
      "behavior",
      "redraft",
      "anchors",
      "pending-confirm",
      "review",
    ].map((stage) => [stage, execute]),
  );
}
