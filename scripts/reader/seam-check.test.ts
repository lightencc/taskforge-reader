import { describe, expect, it } from "vite-plus/test";

import { classify, seamReport } from "./seam-check.ts";

describe("Reader seam accounting", () => {
  it("excludes Reader-owned paths even after the files enter upstream", () => {
    for (const path of [
      "packages/reader-core/src/index.ts",
      "packages/shared/src/readerEvents.ts",
      "packages/contracts/src/reader.ts",
      "apps/server/src/reader/handlers.ts",
      "apps/server/src/mcp/toolkits/reader/tools.ts",
      "apps/web/src/reader/Panel.tsx",
      "scripts/reader/seam-check.ts",
      "docs/reader/design.md",
      ".agents/skills/reader/SKILL.md",
      ".claude/skills/reader/SKILL.md",
    ])
      expect(classify(path, "M"), path).toBe("new-reader");
  });

  it("only exempts designated upstream branding paths", () => {
    for (const path of [
      "assets/prod/logo.svg",
      "apps/mobile/assets/background.png",
      "apps/mobile-nitro/ios/ReactNitro/AppIcon.icon/icon.json",
      "apps/docs/public/logo.svg",
      "apps/web/public/favicon.ico",
      "scripts/export-android-icons.ts",
      "scripts/export-brand-icons.ts",
      "scripts/apply-web-brand-assets.ts",
      "apps/web/index.html",
      "apps/web/vite.config.ts",
      "apps/web/src/branding.ts",
      "apps/web/src/components/T3Wordmark.tsx",
      "apps/web/src/components/sidebar/SidebarChrome.tsx",
      "apps/web/src/components/settings/SettingsPanels.tsx",
      "apps/desktop/package.json",
      "apps/desktop/src/app/DesktopEnvironment.ts",
      "apps/server/src/telemetry/AnalyticsService.ts",
      "apps/server/src/telemetry/AnalyticsService.test.ts",
      "apps/server/src/os-jank.ts",
      "apps/server/src/cli/config.ts",
      "apps/server/src/config.ts",
      "apps/server/src/serverSettings.ts",
      "apps/server/src/provider/antigravityAuthSupport.ts",
      "apps/server/src/auth/ServerSecretStore.ts",
      "pnpm-lock.yaml",
      "apps/web/src/i18n/translations/en.ts",
      "apps/mobile/src/i18n/translations/zh.ts",
    ])
      expect(classify(path, "M"), path).toBe("s10-branding");
    for (const path of [
      "apps/web/src/readerSettings.ts",
      "packages/contracts/src/readerConfig.ts",
      "apps/server/src/auth/ServerSecretStore.test.ts",
      "apps/web/src/i18n/languages.ts",
    ])
      expect(classify(path, "M"), path).toBe("functional-seam");
  });

  it("accounts for renamed and binary files and excludes additions from both budgets", () => {
    const renamed = "apps/web/new\tname.ts";
    const names = [
      "R080",
      "old.ts",
      renamed,
      "A",
      "new.ts",
      "A",
      "assets/new.svg",
      "M",
      "assets/icon.png",
      "M",
      "apps/web/index.html",
      "",
    ];
    const stats = [
      "100\t20\t",
      "old.ts",
      renamed,
      "400\t0\tnew.ts",
      "1\t0\tassets/new.svg",
      "-\t-\tassets/icon.png",
      "300\t101\tapps/web/index.html",
      "",
    ];
    const report = seamReport("base", "m0", names.join("\0"), stats.join("\0"));
    expect(report.files[0]).toEqual({
      path: renamed,
      bucket: "functional-seam",
      added: 100,
      deleted: 20,
      total: 120,
    });
    expect(report.summary).toEqual({
      "functional-seam": { files: 1, added: 100, deleted: 20, total: 120 },
      "s10-branding": { files: 2, added: 300, deleted: 101, total: 401 },
      "new-reader": { files: 2, added: 401, deleted: 0, total: 401 },
    });
    expect(report.pass).toBe(true);
  });

  it.each([
    ["m0", 260, true],
    ["m0", 261, false],
    ["m3", 261, true],
    ["m3", 340, true],
    ["m3", 341, false],
  ] as const)("checks the inclusive %s budget at %i lines", (stage, total, pass) => {
    expect(
      seamReport("base", stage, "M\0a.ts\0M\0b.ts\0", `15\t5\ta.ts\0${total - 21}\t1\tb.ts\0`).pass,
    ).toBe(pass);
  });
});
