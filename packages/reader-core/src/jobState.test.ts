import { expect, it } from "vite-plus/test";
import { createReaderJob, advanceReaderJob } from "./index.ts";
import type { ReaderJobKind } from "./index.ts";
const at = "2026-12-12T00:00:00Z";
const create = (kind: ReaderJobKind) =>
  createReaderJob({ jobId: "j", projectId: "p", kind, startedAt: at });
it("separates seven weighted generation stages from human confirmation", () => {
  let job = create("wiki-full");
  expect(job.stages).toHaveLength(8);
  for (const s of job.stages) {
    const before = job;
    job = advanceReaderJob(job, { type: "start", stage: s.id }, at);
    expect(job.sequence).toBe(before.sequence + 1);
    if (s.id === "pending-confirm") expect(job.percent).toBe(100);
    job = advanceReaderJob(
      job,
      { type: "progress", stage: s.id, percent: 55, detail: "step" },
      at,
      { elapsedSeconds: 15 },
    );
    const high = job.percent;
    job = advanceReaderJob(
      job,
      { type: "progress", stage: s.id, percent: 12, detail: "new estimate" },
      at,
    );
    expect(job.percent).toBe(high);
    job = advanceReaderJob(job, { type: "finish", stage: s.id }, at);
  }
  expect(job).toMatchObject({ phase: "done", percent: 100, endedAt: at });
});
it("preserves completed incremental stages on failure and resumes interrupted work", () => {
  let job = create("wiki-incremental");
  expect(job.stages).toHaveLength(6);
  job = advanceReaderJob(job, { type: "start", stage: "changes" }, at);
  job = advanceReaderJob(job, { type: "finish", stage: "changes" }, at);
  job = advanceReaderJob(job, { type: "start", stage: "dependencies" }, at);
  job = advanceReaderJob(job, { type: "fail", error: "parser failed" }, at);
  expect(job.stages[1]?.error).toBe("parser failed");
  const restart = advanceReaderJob(job, { type: "retry", mode: "from-start" }, at);
  expect(restart.currentStage).toBe("changes");
  expect(restart.percent).toBe(job.percent);
  job = advanceReaderJob(job, { type: "retry", mode: "from-failed" }, at);
  expect(job.stages[0]?.status).toBe("done");
  expect(job.currentStage).toBe("dependencies");
  job = advanceReaderJob(job, { type: "start", stage: "dependencies" }, at);
  job = advanceReaderJob(job, { type: "interrupt" }, at);
  job = advanceReaderJob(job, { type: "resume" }, at);
  job = advanceReaderJob(job, { type: "start", stage: "dependencies" }, at);
  expect(job.phase).toBe("running");
  job = advanceReaderJob(job, { type: "cancel" }, at);
  expect(() => advanceReaderJob(job, { type: "start", stage: "anchors" }, at)).toThrow();
  expect(() => advanceReaderJob(job, { type: "resume" }, at)).toThrow();
});
