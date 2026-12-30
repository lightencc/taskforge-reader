// oxlint-disable effecttsgo/node-builtin-import -- Node child process adapter for the synchronous M1 analyzer.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";
import type { ReaderSqliteStore, StageExecutors } from "@taskforge-reader/mcp";
import type { WikiProgressEvent } from "./enrichWiki.ts";
import type { WikiRequest } from "./wikiWriting.ts";
import type { Publication, StageSummary, WorkerRequest } from "./worker.ts";

export const readerWorkerEntry = NodeURL.fileURLToPath(
  new URL(import.meta.url.endsWith(".ts") ? "../../bin.ts" : "./bin.mjs", import.meta.url),
);

export type WikiProviderErrorClass =
  | "invalid-structured-output"
  | "interrupted"
  | "safety"
  | "login"
  | "quota"
  | "transient"
  | "model";

function extractErrorDetail(cause: unknown): string {
  if (cause instanceof Error) {
    const parts = [cause.name, cause.message];
    const extra = cause as { detail?: unknown; cause?: unknown };
    if (typeof extra.detail === "string") parts.push(extra.detail);
    if (extra.cause !== undefined && extra.cause !== cause) {
      parts.push(extractErrorDetail(extra.cause));
    }
    return parts.filter(Boolean).join(" ");
  }
  return String(cause);
}

export function classifyWikiProviderError(
  cause: unknown,
  signalAborted: boolean,
): WikiProviderErrorClass {
  if (signalAborted) return "interrupted";
  const detail = extractErrorDetail(cause);
  if (/invalid structured output/i.test(detail)) return "invalid-structured-output";
  if (
    /\bturn interrupted\b|\binterrupted\b|\baborterror\b|\baborted\b|\bcancelled\b|\bcanceled\b/i.test(
      detail,
    )
  )
    return "interrupted";
  if (
    /\bsafety\b|content[\s_-]?filter|\bpolicy\b|\bapproval\b|\bblocked\b|\brefused\b/i.test(detail)
  )
    return "safety";
  if (/\bauth\b|\blogin\b|sign[\s.-]?in|\b401\b|\b403\b|unauthorized|forbidden/i.test(detail))
    return "login";
  if (
    /quota|rate[\s.-]?limit|usage[\s.-]?limit|\b429\b|exhausted|too many requests|\bcredit\b|\bbilling\b/i.test(
      detail,
    )
  )
    return "quota";
  if (
    /\b(?:502|503|504)\b|500\s+internal\s+server\s+error|service\s+unavailable|bad\s+gateway|gateway\s+timeout|\beconnreset\b|\betimedout\b|\bepipe\b|\beai_again\b|\benotfound\b|socket\s+hang\s+up|network\s+error|temporarily\s+unavailable|\boverloaded\b/i.test(
      detail,
    )
  )
    return "transient";
  return "model";
}

type WorkerProgressMessage =
  | { processed: number; total: number }
  | WikiProgressEvent
  | { phase: "anchors"; done: number; total: number; percent: number };

function formatProgressDetail(
  message: WikiProgressEvent | { phase: "anchors"; done: number; total: number; percent: number },
): string {
  if (message.phase === "book-audit") return `book-audit:${message.done}/${message.total}`;
  if (message.phase === "group-audit")
    return `group-audit:${message.round ?? 1}:${message.done}/${message.total}`;
  if (message.phase === "revising")
    return `revising:${message.round ?? 1}:${message.done}/${message.total}`;
  return `${message.phase}:${message.done}/${message.total}`;
}

interface WorkerHost {
  executable: string;
  isExecutable: boolean;
  environment: NodeJS.ProcessEnv;
  homeDir: string;
}
export async function runPreflight(
  host: WorkerHost,
  root: string,
  jobId: string,
  sequence: number,
  signal: AbortSignal,
) {
  const { stdout } = await NodeUtil.promisify(NodeChildProcess.execFile)(
    host.executable,
    [
      ...(host.isExecutable ? [] : [readerWorkerEntry]),
      "__reader-job",
      host.homeDir,
      jobId,
      String(sequence),
      "preflight",
    ],
    {
      signal,
      windowsHide: true,
      env: {
        ...host.environment,
        ELECTRON_RUN_AS_NODE: "1",
        GIT_CEILING_DIRECTORIES: NodePath.dirname(root),
        GIT_NO_LAZY_FETCH: "1",
      },
    },
  );
  return JSON.parse(stdout) as unknown;
}

export function makeExecutors(
  host: WorkerHost,
  store: ReaderSqliteStore,
  write?: (r: WikiRequest, signal: AbortSignal) => Promise<unknown>,
): StageExecutors {
  type Stop = "checkpoint" | "review-budget" | `review-budget:${number}:${number}`;
  const invokeWrite = async (
    request: WikiRequest,
    signal: AbortSignal,
    reserve: () => Stop | undefined,
  ): Promise<{
    value?: unknown;
    error?: WikiProviderErrorClass | Stop | "analysis";
  }> => {
    if (!write) return { error: "model" };
    if (signal.aborted) return { error: "interrupted" };
    try {
      const stop = reserve();
      if (stop) return { error: stop };
    } catch {
      return { error: "analysis" };
    }
    try {
      return { value: await write(request, signal) };
    } catch (cause) {
      return { error: classifyWikiProviderError(cause, signal.aborted) };
    }
  };

  const execute: StageExecutors[string] = ({ snapshot, signal, repoRoot, progress }) => {
    const { jobId, currentStage: stage } = snapshot;
    const reserve = (proof?: WorkerRequest["recheck"]) =>
      store.transaction<Stop | undefined>(() => {
        const current = store.getJob(jobId)?.snapshot;
        if (
          current?.phase !== "running" ||
          current.currentStage !== stage ||
          current.stages.find((s) => s.id === stage)?.startedAt !==
            snapshot.stages.find((s) => s.id === stage)?.startedAt
        )
          return "review-budget";
        if (current.recheck !== snapshot.recheck) return "checkpoint";
        const key = snapshot.recheck ? "data:recheck-cost" : "data:cost";
        const calls = Number(store.getStage(jobId, key)?.result_json ?? 0);
        const keys = snapshot.review?.keys ?? [];
        if (!Number.isSafeInteger(calls) || calls < 0) return "review-budget";
        if (snapshot.recovery && !snapshot.recheck && calls >= snapshot.recovery.budget)
          return "review-budget";
        if (snapshot.recheck) {
          const groups = Math.ceil(keys.length / 4);
          const limit = keys.length + 1 + groups;
          if (
            !keys.length ||
            !proof ||
            proof.length !== limit ||
            JSON.stringify(current.review?.keys) !== JSON.stringify(snapshot.review?.keys) ||
            JSON.stringify(current.recovery) !== JSON.stringify(snapshot.recovery) ||
            JSON.stringify(current.wikiModel) !== JSON.stringify(snapshot.wikiModel)
          )
            return "checkpoint";
          // Bind the worker's ordered replay to the approved pages and the next audit round.
          const round = snapshot.recovery ? 0 : 2;
          const planned = new Set<string>(keys.map((id) => `revision:${round}:${id}`));
          planned.add(`audit:book:${round + 1}`);
          for (let i = 0; i < groups; i++) planned.add(`audit:group:${round + 1}:${i}`);
          // Revalidate the replayed prefix inside the same transaction as the debit.
          let needed = 0;
          for (const [id, expected] of proof) {
            if (!planned.delete(id)) return "checkpoint";
            const entry = store.getStage(jobId, "data:" + id);
            if (expected === null) {
              if (entry) return "checkpoint";
              needed++;
            } else if (
              needed ||
              entry?.status !== "done" ||
              NodeCrypto.createHash("sha256").update(String(entry.result_json)).digest("hex") !==
                expected
            ) {
              return "checkpoint";
            }
          }
          if (!needed || calls < limit - needed) return "checkpoint";
          if (calls >= limit) return "review-budget";
          if (limit - calls < needed) return `review-budget:${limit - calls}:${needed}`;
        }
        store.cacheStage(jobId, key, calls + 1);
        return undefined;
      });
    if (stage !== "changes" && snapshot.scope?.changedFiles === 0) return { status: "skipped" };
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
          stdio: ["pipe", "pipe", "pipe"],
          env: {
            ...host.environment,
            ELECTRON_RUN_AS_NODE: "1",
            GIT_CEILING_DIRECTORIES: NodePath.dirname(repoRoot),
            GIT_NO_LAZY_FETCH: "1",
          },
        },
      );
      let stderrTail = "";
      worker.stderr?.on("data", (chunk: Buffer | string) => {
        stderrTail = (stderrTail + String(chunk)).slice(-4096);
      });
      const workerAbort = new AbortController();
      const onOuterAbort = () => workerAbort.abort();
      if (signal.aborted) workerAbort.abort();
      else signal.addEventListener("abort", onOuterAbort, { once: true });
      const cleanupSignals = () => {
        signal.removeEventListener("abort", onOuterAbort);
        workerAbort.abort();
      };
      let lastProviderError: string | undefined;
      const failed = () => {
        cleanupSignals();
        if (!signal.aborted && stderrTail.trim()) {
          process.stderr.write(`[reader-job:${stage}] worker failed: ${stderrTail.trim()}\n`);
        }
        reject(new Error(lastProviderError ?? "analysis"));
      };
      worker.stdin.on("error", () => {
        if (!signal.aborted) failed();
      });
      const reply = (message: unknown) => {
        if (!workerAbort.signal.aborted && worker.stdin.writable) {
          worker.stdin.write(
            JSON.stringify(message)
              .replace(/\u2028/g, "\\u2028")
              .replace(/\u2029/g, "\\u2029") + "\n",
          );
        }
      };
      let result: StageSummary | undefined;
      NodeReadline.createInterface({ input: worker.stdout }).on("line", (line) => {
        try {
          const message: StageSummary | WorkerRequest | WorkerProgressMessage = JSON.parse(line);
          if ("task" in message) {
            if (workerAbort.signal.aborted) return;
            const { recheck, requestId, ...request } = message;
            if (snapshot.cacheOnly && !snapshot.recheck) {
              reply({ error: "checkpoint", ...(requestId !== undefined && { requestId }) });
              return;
            }
            void invokeWrite(request, workerAbort.signal, () => reserve(recheck)).then(
              (outcome) => {
                if (outcome.error && outcome.error !== "invalid-structured-output")
                  lastProviderError = outcome.error;
                reply({ ...outcome, ...(requestId !== undefined && { requestId }) });
              },
            );
          } else if ("phase" in message) {
            progress(message.percent, formatProgressDetail(message));
          } else if ("processed" in message) {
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
        cleanupSignals();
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
            const current = NodeCrypto.createHash("sha256")
              .update(JSON.stringify(store.listDrafts(repoRoot)))
              .digest("hex");
            if (current !== output.previousDrafts) throw new Error("changed");
            store.cacheStage(jobId, "data:managed", output.managed);
            if (output.remove.length) store.archiveDrafts(repoRoot, jobId, output.remove);
            const byPage = Map.groupBy(output.report.violations, (v) => v.pageId);
            for (const page of output.pages) {
              const violations = [...(byPage.get(null) ?? []), ...(byPage.get(page.id) ?? [])];
              store.saveDraft(repoRoot, page, {
                passed: !violations.length && !page.audit?.issues.length,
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
