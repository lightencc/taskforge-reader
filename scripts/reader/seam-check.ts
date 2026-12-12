#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";

import { git } from "../check-changed.ts";

const encodeReport = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const budgets = { m0: 260, m3: 340 };
const readerDirectories = [
  "apps/server/src/reader/",
  "apps/server/src/mcp/toolkits/reader/",
  "apps/web/src/reader/",
  "scripts/reader/",
  "docs/reader/",
  ".agents/skills/reader/",
  ".claude/skills/reader/",
];

const brandingDirectories = [
  "assets/",
  "apps/mobile/assets/",
  "apps/mobile-nitro/ios/ReactNitro/AppIcon.icon/",
  "apps/web/public/",
  "apps/desktop/src/",
  "apps/web/src/i18n/translations/",
  "apps/mobile/src/i18n/translations/",
];
const brandingFiles = new Set([
  "scripts/export-android-icons.ts",
  "scripts/export-brand-icons.ts",
  "scripts/apply-web-brand-assets.ts",
  "apps/docs/public/logo.svg",
  "apps/web/index.html",
  "apps/web/vite.config.ts",
  "apps/web/src/branding.ts",
  "apps/web/src/components/T3Wordmark.tsx",
  "apps/web/src/components/sidebar/SidebarChrome.tsx",
  "apps/web/src/components/settings/SettingsPanels.tsx",
  "apps/desktop/package.json",
  "apps/server/src/telemetry/AnalyticsService.ts",
  "apps/server/src/telemetry/AnalyticsService.test.ts",
  "apps/server/src/os-jank.ts",
  "apps/server/src/cli/config.ts",
  "apps/server/src/config.ts",
  "apps/server/src/serverSettings.ts",
  "apps/server/src/provider/antigravityAuthSupport.ts",
  "apps/server/src/auth/ServerSecretStore.ts",
  "pnpm-lock.yaml",
]);

export function classify(path: string, status: string) {
  if (
    status === "A" ||
    path.startsWith("packages/reader-") ||
    path.startsWith("packages/shared/src/reader") ||
    path === "packages/contracts/src/reader.ts" ||
    readerDirectories.some((prefix) => path.startsWith(prefix))
  ) {
    return "new-reader";
  }
  if (brandingFiles.has(path) || brandingDirectories.some((prefix) => path.startsWith(prefix))) {
    return "s10-branding";
  }
  return "functional-seam";
}

export function seamReport(
  base: string,
  stage: keyof typeof budgets,
  nameStatus: string,
  numstat: string,
) {
  const statuses = new Map<string, string>();
  const names = nameStatus.split("\0");
  for (let i = 0; names[i];) {
    const status = names[i++]!;
    if (/^[RC]/.test(status)) i++; // Git lists both the old and new paths.
    statuses.set(names[i++]!, status);
  }

  const files = [];
  const records = numstat.split("\0");
  for (let i = 0; records[i];) {
    const record = records[i++]!;
    const firstTab = record.indexOf("\t");
    const secondTab = record.indexOf("\t", firstTab + 1);
    // Binary diffs have "-" in both line-count fields.
    const added = Number(record.slice(0, firstTab).replace("-", "0"));
    const deleted = Number(record.slice(firstTab + 1, secondTab).replace("-", "0"));
    let path = record.slice(secondTab + 1);
    if (!path) {
      i++; // Renames/copies encode an empty path followed by source and destination.
      path = records[i++]!;
    }
    const status = statuses.get(path);
    if (!status) throw new Error(`Missing Git status for ${path}`);
    files.push({
      path,
      bucket: classify(path, status),
      added,
      deleted,
      total: added + deleted,
    } as const);
  }

  const summary = {
    "functional-seam": { files: 0, added: 0, deleted: 0, total: 0 },
    "s10-branding": { files: 0, added: 0, deleted: 0, total: 0 },
    "new-reader": { files: 0, added: 0, deleted: 0, total: 0 },
  };
  for (const file of files) {
    const bucket = summary[file.bucket];
    bucket.files++;
    bucket.added += file.added;
    bucket.deleted += file.deleted;
    bucket.total += file.total;
  }
  const budget = budgets[stage];
  return { base, stage, budget, files, summary, pass: summary["functional-seam"].total <= budget };
}

function formatReport(report: ReturnType<typeof seamReport>) {
  const row = (
    { added, deleted, total }: { added: number; deleted: number; total: number },
    label: string,
  ) =>
    [`+${added}`.padStart(7), `-${deleted}`.padStart(7), String(total).padStart(7), label].join(
      "  ",
    );
  return [
    `Functional seams since ${report.base}`,
    "  Added  Deleted    Total  File",
    ...report.files
      .filter((file) => file.bucket === "functional-seam")
      .map((file) => row(file, file.path)),
    row(report.summary["functional-seam"], "Functional total"),
    row(
      report.summary["s10-branding"],
      `S10 branding (${report.summary["s10-branding"].files} files, excluded)`,
    ),
    `New/Reader-owned: ${report.summary["new-reader"].files} files`,
    `${report.pass ? "PASS" : "FAIL"} ${report.stage.toUpperCase()}: ${report.summary["functional-seam"].total} / ${report.budget} lines`,
  ].join("\n");
}

const command = Command.make(
  "seam-check",
  {
    base: Flag.String("base").pipe(Flag.optional),
    stage: Flag.Literals("stage", ["m0", "m3"]).pipe(Flag.withDefault("m0" as const)),
    json: Flag.Boolean("json").pipe(Flag.withDefault(false)),
  },
  Effect.fn(function* ({ base, stage, json }) {
    const revision = yield* Option.match(base, {
      onSome: (ref) => git(".", ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]),
      onNone: () =>
        git(".", ["merge-base", "HEAD", "994feb8fb8"]).pipe(
          Effect.catch(() => git(".", ["merge-base", "HEAD", "origin/main"])),
        ),
    });
    const ref = revision.toString().trim();
    const args = ["-z", "--find-renames", "--no-relative", "--diff-filter=AMCR", ref, "--"];
    const names = yield* git(".", ["diff", "--name-status", ...args]);
    const stats = yield* git(".", ["diff", "--numstat", ...args]);
    const report = seamReport(ref, stage, names.toString(), stats.toString());
    yield* Console.log(json ? yield* encodeReport(report) : formatReport(report));
    if (!report.pass) process.exitCode = 1;
  }),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
