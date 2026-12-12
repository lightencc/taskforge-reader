import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { resolveBaseDir } from "../os-jank.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import {
  prepareAntigravityProfile,
  resolveAntigravityInstanceDirectories,
} from "../provider/antigravityAuthSupport.ts";
import * as AnalyticsService from "../telemetry/AnalyticsService.ts";
import {
  readOfficialAntigravityEnabledFallback,
  readOfficialSecret,
  seedReadOnlyAntigravityCredentialsIfMissing,
} from "./officialCredentials.ts";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "Reader official credentials & isolation",
  (it) => {
    it.effect(
      "reuses official T3 secrets read-only via ServerSecretStore while writing/removing only in Reader dir",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "reader-official-secrets-" });
          const officialUserdata = path.join(root, "official-t3", "userdata");
          const officialSecretsDir = path.join(officialUserdata, "secrets");
          const readerBaseDir = path.join(root, "reader-home");
          const readerStateDir = path.join(readerBaseDir, "userdata");
          const readerSecretsDir = path.join(readerStateDir, "secrets");

          yield* fs.makeDirectory(officialSecretsDir, { recursive: true });
          const officialSecretPath = path.join(officialSecretsDir, "provider-auth-codex.bin");
          const officialBytes = textEncoder.encode('{"token":"official-fixture-token"}');
          yield* fs.writeFile(officialSecretPath, officialBytes);
          yield* fs.writeFile(
            path.join(officialSecretsDir, "session-signing-key.bin"),
            textEncoder.encode("official-local-signing-key"),
          );
          const beforeStat = yield* fs.stat(officialSecretPath);

          const storeLayer = Layer.mergeAll(
            ServerSecretStore.layer.pipe(
              Layer.provide(ServerConfig.layerTest(readerBaseDir, readerBaseDir)),
            ),
            Layer.succeed(HostProcess.Environment, {
              READER_OFFICIAL_T3_USERDATA_DIR: officialUserdata,
            }),
          );

          yield* Effect.gen(function* () {
            const secretStore = yield* ServerSecretStore.ServerSecretStore;

            const reused = yield* secretStore.get("provider-auth-codex");
            assert.isTrue(Option.isSome(reused));
            assert.equal(
              textDecoder.decode(Option.getOrThrow(reused)),
              '{"token":"official-fixture-token"}',
            );
            assert.isFalse(
              yield* fs.exists(path.join(readerSecretsDir, "provider-auth-codex.bin")),
            );

            // Server-local signing keys must never cross installs.
            assert.isTrue(Option.isNone(yield* secretStore.get("session-signing-key")));

            const readerOverride = textEncoder.encode('{"token":"reader-override-token"}');
            yield* secretStore.set("provider-auth-codex", readerOverride);
            const afterSet = yield* secretStore.get("provider-auth-codex");
            assert.equal(
              textDecoder.decode(Option.getOrThrow(afterSet)),
              '{"token":"reader-override-token"}',
            );
            assert.isTrue(yield* fs.exists(path.join(readerSecretsDir, "provider-auth-codex.bin")));

            yield* secretStore.remove("provider-auth-codex");
            assert.isFalse(
              yield* fs.exists(path.join(readerSecretsDir, "provider-auth-codex.bin")),
            );
          }).pipe(Effect.provide(storeLayer));

          const afterStat = yield* fs.stat(officialSecretPath);
          assert.isTrue(Equal.equals(afterStat.mtime, beforeStat.mtime));
          assert.equal(afterStat.size, beforeStat.size);
          assert.deepEqual(
            Array.from(yield* fs.readFile(officialSecretPath)),
            Array.from(officialBytes),
          );

          for (const invalidName of ["", ".", "..", "../escape", "a/b", "a\\b", "bad\0name"]) {
            const result = yield* readOfficialSecret(invalidName, readerStateDir).pipe(
              Effect.provideService(HostProcess.Environment, {
                READER_OFFICIAL_T3_USERDATA_DIR: officialUserdata,
              }),
            );
            assert.isTrue(Option.isNone(result));
          }

          // Self-reference guard: never read official dir when Reader points at the same directory.
          const selfRef = yield* readOfficialSecret("provider-auth-codex", officialUserdata).pipe(
            Effect.provideService(HostProcess.Environment, {
              READER_OFFICIAL_T3_USERDATA_DIR: officialUserdata,
            }),
          );
          assert.isTrue(Option.isNone(selfRef));
        }),
    );

    it.effect("resolves default ~/.t3/userdata read-only when env override is unset", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fakeHome = yield* fs.makeTempDirectoryScoped({ prefix: "reader-default-official-" });
        const officialSecretsDir = path.join(fakeHome, ".t3", "userdata", "secrets");
        const readerStateDir = path.join(fakeHome, ".taskforge-reader", "userdata");
        yield* fs.makeDirectory(officialSecretsDir, { recursive: true });
        yield* fs.writeFile(
          path.join(officialSecretsDir, "provider-config-fixture.bin"),
          textEncoder.encode("fixture-api-key"),
        );

        const reused = yield* readOfficialSecret("provider-config-fixture", readerStateDir).pipe(
          Effect.provideService(HostProcess.HomeDirectory, fakeHome),
          Effect.provideService(HostProcess.Environment, {}),
        );
        assert.equal(textDecoder.decode(Option.getOrThrow(reused)), "fixture-api-key");
      }),
    );

    it.effect(
      "seeds Antigravity credentials read-only into Reader profile without modifying official files",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const platform = yield* HostProcess.Platform;
          const executablePath = yield* HostProcess.ExecutablePath;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "reader-official-agy-" });
          const officialUserdata = path.join(root, "official-t3", "userdata");
          const readerStateDir = path.join(root, "reader-home", "userdata");
          const instanceId = ProviderInstanceId.make("antigravity");

          const officialDirs = yield* resolveAntigravityInstanceDirectories(
            officialUserdata,
            instanceId,
          );
          const readerDirs = yield* resolveAntigravityInstanceDirectories(
            readerStateDir,
            instanceId,
          );
          const officialAcpDir = path.join(officialDirs.profile, "antigravity-acp");
          yield* fs.makeDirectory(path.join(officialAcpDir, "conversations"), { recursive: true });
          yield* fs.makeDirectory(path.join(officialAcpDir, "tmp"), { recursive: true });

          const officialOAuthTokenPath = path.join(officialAcpDir, "antigravity-oauth-token");
          const officialOAuthCredsPath = path.join(officialDirs.profile, "oauth_creds.json");
          const officialAccountsPath = path.join(officialDirs.profile, "google_accounts.json");
          const oauthTokenBody = '{"id_token_email":"reader-test@example.com","token":"fixture"}';
          const oauthCredsBody = '{"access_token":"fixture-access","refresh_token":"fixture-ref"}';
          const accountsBody = '{"active":"reader-test@example.com"}';

          yield* fs.writeFileString(officialOAuthTokenPath, oauthTokenBody);
          yield* fs.writeFileString(officialOAuthCredsPath, oauthCredsBody);
          yield* fs.writeFileString(officialAccountsPath, accountsBody);
          // Runtime artifacts must never be copied into Reader's isolated profile.
          yield* fs.writeFileString(
            path.join(officialAcpDir, "conversations", "session.db"),
            "sqlite-bytes",
          );
          yield* fs.writeFileString(path.join(officialAcpDir, "tmp", "scratch.tmp"), "temp");
          yield* fs.writeFileString(path.join(officialAcpDir, "runtime.lock"), "locked");
          yield* fs.writeFileString(path.join(officialAcpDir, "debug.log"), "log-line");

          const beforeTokenStat = yield* fs.stat(officialOAuthTokenPath);
          const beforeCredsStat = yield* fs.stat(officialOAuthCredsPath);

          const prepared = yield* prepareAntigravityProfile({
            profileDirectory: readerDirs.profile,
            userHome: path.join(root, "empty-home"),
            runtimeExecutablePath: executablePath,
          }).pipe(
            Effect.provideService(HostProcess.Environment, {
              READER_OFFICIAL_T3_USERDATA_DIR: officialUserdata,
            }),
          );

          const readerTokenPath = path.join(prepared.acpDirectory, "antigravity-oauth-token");
          const readerCredsPath = path.join(prepared.geminiHome, "oauth_creds.json");
          const readerAccountsPath = path.join(prepared.geminiHome, "google_accounts.json");

          assert.equal(yield* fs.readFileString(readerTokenPath), oauthTokenBody);
          assert.equal(yield* fs.readFileString(readerCredsPath), oauthCredsBody);
          assert.equal(yield* fs.readFileString(readerAccountsPath), accountsBody);
          if (platform !== "win32") {
            assert.equal((yield* fs.stat(readerTokenPath)).mode & 0o777, 0o600);
            assert.equal((yield* fs.stat(readerCredsPath)).mode & 0o777, 0o600);
          }

          assert.isFalse(
            yield* fs.exists(path.join(prepared.acpDirectory, "conversations", "session.db")),
          );
          assert.isFalse(yield* fs.exists(path.join(prepared.acpDirectory, "tmp", "scratch.tmp")));
          assert.isFalse(yield* fs.exists(path.join(prepared.acpDirectory, "runtime.lock")));
          assert.isFalse(yield* fs.exists(path.join(prepared.acpDirectory, "debug.log")));

          // Modifying or deleting Reader's copy must leave official credentials untouched.
          const refreshedBody = '{"id_token_email":"reader-test@example.com","token":"refreshed"}';
          yield* fs.writeFileString(readerTokenPath, refreshedBody);
          yield* fs.remove(readerCredsPath);

          // Existing local Reader credential prevents re-seeding over Reader's refreshed copy.
          const secondSeed = yield* seedReadOnlyAntigravityCredentialsIfMissing(
            readerDirs.profile,
            instanceId,
            readerStateDir,
          ).pipe(
            Effect.provideService(HostProcess.Environment, {
              READER_OFFICIAL_T3_USERDATA_DIR: officialUserdata,
            }),
          );
          assert.equal(secondSeed.seeded, false);
          assert.equal(yield* fs.readFileString(readerTokenPath), refreshedBody);

          const afterTokenStat = yield* fs.stat(officialOAuthTokenPath);
          const afterCredsStat = yield* fs.stat(officialOAuthCredsPath);
          assert.isTrue(Equal.equals(afterTokenStat.mtime, beforeTokenStat.mtime));
          assert.isTrue(Equal.equals(afterCredsStat.mtime, beforeCredsStat.mtime));
          assert.equal(yield* fs.readFileString(officialOAuthTokenPath), oauthTokenBody);
          assert.equal(yield* fs.readFileString(officialOAuthCredsPath), oauthCredsBody);
        }),
    );

    it.effect(
      "degrades gracefully on missing or corrupt official credentials and inherits antigravity enabled preference read-only",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "reader-official-corrupt-" });
          const officialUserdata = path.join(root, "official-t3", "userdata");
          const readerStateDir = path.join(root, "reader-home", "userdata");
          const instanceId = ProviderInstanceId.make("antigravity");

          const officialDirs = yield* resolveAntigravityInstanceDirectories(
            officialUserdata,
            instanceId,
          );
          const readerDirs = yield* resolveAntigravityInstanceDirectories(
            readerStateDir,
            instanceId,
          );

          // Missing official directory degrades cleanly.
          const missingResult = yield* seedReadOnlyAntigravityCredentialsIfMissing(
            readerDirs.profile,
            instanceId,
            readerStateDir,
          ).pipe(
            Effect.provideService(HostProcess.Environment, {
              READER_OFFICIAL_T3_USERDATA_DIR: officialUserdata,
            }),
          );
          assert.deepEqual(missingResult, { seeded: false, copiedFiles: [] });

          // Corrupt JSON and empty token files are skipped cleanly so normal login writes into Reader's dir.
          const officialAcpDir = path.join(officialDirs.profile, "antigravity-acp");
          yield* fs.makeDirectory(officialAcpDir, { recursive: true });
          yield* fs.writeFileString(path.join(officialDirs.profile, "oauth_creds.json"), "{broken");
          yield* fs.writeFileString(path.join(officialAcpDir, "antigravity-oauth-token"), "");

          const corruptResult = yield* seedReadOnlyAntigravityCredentialsIfMissing(
            readerDirs.profile,
            instanceId,
            readerStateDir,
          ).pipe(
            Effect.provideService(HostProcess.Environment, {
              READER_OFFICIAL_T3_USERDATA_DIR: officialUserdata,
            }),
          );
          assert.deepEqual(corruptResult, { seeded: false, copiedFiles: [] });

          const readerAcpDir = path.join(readerDirs.profile, "antigravity-acp");
          yield* fs.makeDirectory(readerAcpDir, { recursive: true });
          const freshLoginToken = '{"id_token_email":"fresh@example.com","token":"fresh-login"}';
          yield* fs.writeFileString(
            path.join(readerAcpDir, "antigravity-oauth-token"),
            freshLoginToken,
          );
          assert.equal(
            yield* fs.readFileString(path.join(officialAcpDir, "antigravity-oauth-token")),
            "",
          );

          // Read-only Antigravity enabled preference inheritance from official settings.json.
          const officialSettingsPath = path.join(officialUserdata, "settings.json");
          const officialSettingsBody =
            '{"providerInstances":{"antigravity":{"driver":"antigravity","enabled":true,"config":{}}}}';
          yield* fs.writeFileString(officialSettingsPath, officialSettingsBody);
          const beforeSettingsStat = yield* fs.stat(officialSettingsPath);

          const inherited = yield* readOfficialAntigravityEnabledFallback(readerStateDir).pipe(
            Effect.provideService(HostProcess.Environment, {
              READER_OFFICIAL_T3_USERDATA_DIR: officialUserdata,
            }),
          );
          assert.equal(Option.getOrUndefined(inherited), true);

          // Explicit Reader override wins over official settings.json.
          yield* fs.makeDirectory(readerStateDir, { recursive: true });
          yield* fs.writeFileString(
            path.join(readerStateDir, "settings.json"),
            '{"providerInstances":{"antigravity":{"driver":"antigravity","enabled":false,"config":{}}}}',
          );
          const overridden = yield* readOfficialAntigravityEnabledFallback(readerStateDir).pipe(
            Effect.provideService(HostProcess.Environment, {
              READER_OFFICIAL_T3_USERDATA_DIR: officialUserdata,
            }),
          );
          assert.isTrue(Option.isNone(overridden));

          const afterSettingsStat = yield* fs.stat(officialSettingsPath);
          assert.isTrue(Equal.equals(afterSettingsStat.mtime, beforeSettingsStat.mtime));
          assert.equal(yield* fs.readFileString(officialSettingsPath), officialSettingsBody);
        }),
    );

    it.effect(
      "resolves default T3CODE_HOME to ~/.taskforge-reader when unset and honors explicit overrides",
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const fakeHome = path.resolve("/tmp/taskforge-reader-home-fixture");

          const defaultDir = yield* resolveBaseDir(undefined).pipe(
            Effect.provideService(HostProcess.HomeDirectory, fakeHome),
          );
          const blankDir = yield* resolveBaseDir("   ").pipe(
            Effect.provideService(HostProcess.HomeDirectory, fakeHome),
          );
          const tildeDir = yield* resolveBaseDir("~/custom-reader").pipe(
            Effect.provideService(HostProcess.HomeDirectory, fakeHome),
          );
          const explicitDir = yield* resolveBaseDir("/tmp/explicit-reader-home").pipe(
            Effect.provideService(HostProcess.HomeDirectory, fakeHome),
          );

          assert.equal(defaultDir, path.join(fakeHome, ".taskforge-reader"));
          assert.equal(blankDir, path.join(fakeHome, ".taskforge-reader"));
          assert.equal(tildeDir, path.resolve(path.join(fakeHome, "custom-reader")));
          assert.equal(explicitDir, path.resolve("/tmp/explicit-reader-home"));
        }),
    );

    it.effect(
      "keeps production telemetry disabled by default unless T3CODE_TELEMETRY_ENABLED=true",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const tempDir = yield* fs.makeTempDirectoryScoped({
            prefix: "reader-telemetry-default-",
          });

          const runWithTelemetryConfig = Effect.fnUntraced(function* (
            config: Readonly<Record<string, unknown>>,
          ) {
            let requests = 0;
            const client = HttpClient.make((request) =>
              Effect.sync(() => {
                requests += 1;
                return HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }));
              }),
            );
            const runtimeLayer = AnalyticsService.layer.pipe(
              Layer.provideMerge(ServerConfig.layerTest(tempDir, tempDir)),
              Layer.provide(
                ConfigProvider.layer(
                  ConfigProvider.fromUnknown({
                    ...config,
                    T3CODE_TELEMETRY_KEY: "phc_test_key",
                    T3CODE_TELEMETRY_HOST: "http://localhost",
                  }),
                ),
              ),
              Layer.provide(
                Layer.mergeAll(
                  Layer.succeed(HostProcess.Environment, {}),
                  Layer.succeed(HostProcess.Platform, "darwin"),
                  Layer.succeed(HostProcess.Architecture, "arm64"),
                  Layer.succeed(HttpClient.HttpClient, client),
                  ManagedPolicy.layerTest(),
                ),
              ),
            );

            const recorded = yield* Effect.gen(function* () {
              const analytics = yield* AnalyticsService.AnalyticsService;
              const queued = yield* analytics.record("reader.telemetry.check");
              yield* analytics.flush;
              return queued;
            }).pipe(Effect.provide(runtimeLayer));
            return { recorded, requests };
          });

          const defaultRun = yield* runWithTelemetryConfig({});
          assert.equal(defaultRun.recorded, false);
          assert.equal(defaultRun.requests, 0);

          const optInRun = yield* runWithTelemetryConfig({ T3CODE_TELEMETRY_ENABLED: true });
          assert.equal(optInRun.recorded, true);
          assert.equal(optInRun.requests, 1);
        }),
    );
  },
);
