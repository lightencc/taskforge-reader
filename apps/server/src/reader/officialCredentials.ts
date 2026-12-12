import * as HostProcess from "@t3tools/shared/HostProcess";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

const decodeLenientJson = Schema.decodeUnknownOption(fromLenientJson(Schema.Unknown));
const decodeStrictJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

const MAX_CREDENTIAL_FILE_BYTES = 1024 * 1024;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/i;

// Server-local identity and signing keys must never be shared across separate installs.
const LOCAL_ONLY_SECRET_NAMES: ReadonlySet<string> = new Set([
  "session-signing-key",
  "asset-access-signing-key",
  "cloud-link-ed25519-key-pair",
  "cloud-link-ed25519-private-key",
  "cloud-link-ed25519-public-key",
]);

const ANTIGRAVITY_CREDENTIAL_FILES = [
  "antigravity-oauth-token",
  "acp_token.json",
  "oauth_creds.json",
  "google_accounts.json",
  "credentials.json",
  "token.json",
  "auth.json",
] as const;

const ANTIGRAVITY_PROFILE_SUBDIRS = ["", "antigravity-acp"] as const;

export interface AntigravityCredentialSeedResult {
  readonly seeded: boolean;
  readonly copiedFiles: ReadonlyArray<string>;
}

function isLocalOnlySecretName(name: string): boolean {
  return (
    LOCAL_ONLY_SECRET_NAMES.has(name) ||
    name.endsWith("-signing-key") ||
    name.startsWith("cloud-link-") ||
    name.startsWith("relay-")
  );
}

function isValidSecretName(name: string): boolean {
  return name.length > 0 && name !== "." && name !== ".." && !/[/\\\0]/.test(name);
}

function normalizePathForComparison(
  pathService: Path.Path,
  platform: NodeJS.Platform,
  targetPath: string,
): string {
  const resolved = pathService.resolve(targetPath);
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

function decodeUtf8Text(bytes: Uint8Array): string | undefined {
  try {
    return utf8Decoder.decode(bytes);
  } catch {
    return undefined;
  }
}

function isValidJsonObject(text: string): boolean {
  const decoded = decodeStrictJson(text);
  return (
    Option.isSome(decoded) && Predicate.isObject(decoded.value) && !Array.isArray(decoded.value)
  );
}

function isValidCredentialFileContent(fileName: string, bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_CREDENTIAL_FILE_BYTES) {
    return false;
  }
  const text = decodeUtf8Text(bytes);
  if (text === undefined) {
    return false;
  }
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (fileName.endsWith(".json")) {
    return isValidJsonObject(trimmed);
  }
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    return Option.isSome(decodeStrictJson(trimmed));
  }
  return true;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const isSymlink = Effect.fn("reader.officialCredentials.isSymlink")(function* (filePath: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readLink(filePath).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
});

const readRegularFileBytes = Effect.fn("reader.officialCredentials.readRegularFileBytes")(
  function* (filePath: string) {
    const fs = yield* FileSystem.FileSystem;
    if (yield* isSymlink(filePath)) {
      return Option.none<Uint8Array>();
    }
    const stat = yield* fs.stat(filePath).pipe(Effect.option);
    if (Option.isNone(stat) || stat.value.type !== "File") {
      return Option.none<Uint8Array>();
    }
    const bytes = yield* fs.readFile(filePath).pipe(Effect.option);
    if (Option.isNone(bytes)) {
      return Option.none<Uint8Array>();
    }
    return Option.some(Uint8Array.from(bytes.value));
  },
);

const resolveOfficialT3UserdataDir = Effect.fn(
  "reader.officialCredentials.resolveOfficialT3UserdataDir",
)(function* (readerStateDir: string) {
  const env = yield* HostProcess.Environment;
  const homeDir = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;
  const pathService = yield* Path.Path;
  const trimmedReaderDir = readerStateDir.trim();
  if (trimmedReaderDir.length === 0) {
    return undefined;
  }
  const override = env.READER_OFFICIAL_T3_USERDATA_DIR?.trim();
  // Keep unrelated Vitest suites isolated from the developer's live ~/.t3/userdata unless opted in.
  if (!override && env.VITEST !== undefined) {
    return undefined;
  }
  const officialDir =
    override && override.length > 0
      ? pathService.resolve(override)
      : pathService.join(homeDir, ".t3", "userdata");
  if (
    normalizePathForComparison(pathService, platform, trimmedReaderDir) ===
    normalizePathForComparison(pathService, platform, officialDir)
  ) {
    return undefined;
  }
  return officialDir;
});

function parseAntigravityProfilePath(
  pathService: Path.Path,
  profileDir: string,
): { readonly profileKey: string; readonly readerStateDir: string } | undefined {
  const resolved = pathService.resolve(profileDir);
  const profileKey = pathService.basename(resolved);
  if (!SHA256_HEX_PATTERN.test(profileKey)) {
    return undefined;
  }
  const antigravityDir = pathService.dirname(resolved);
  if (pathService.basename(antigravityDir) !== "antigravity") {
    return undefined;
  }
  const providersDir = pathService.dirname(antigravityDir);
  if (pathService.basename(providersDir) !== "providers") {
    return undefined;
  }
  return {
    profileKey,
    readerStateDir: pathService.dirname(providersDir),
  };
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return Predicate.isObject(value) && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

function hasExplicitAntigravityOverride(document: unknown): boolean {
  const root = asRecord(document);
  if (root === undefined) {
    return false;
  }
  const providerInstances = asRecord(root.providerInstances);
  const defaultInstance = asRecord(providerInstances?.antigravity);
  if (defaultInstance !== undefined) {
    if (typeof defaultInstance.enabled === "boolean") {
      return true;
    }
    const config = asRecord(defaultInstance.config);
    if (typeof config?.enabled === "boolean") {
      return true;
    }
  }
  const legacyProviders = asRecord(root.providers);
  const legacyAntigravity = asRecord(legacyProviders?.antigravity);
  return typeof legacyAntigravity?.enabled === "boolean";
}

function isOfficialAntigravityEnabled(document: unknown): boolean {
  const root = asRecord(document);
  if (root === undefined) {
    return false;
  }
  const providerInstances = asRecord(root.providerInstances);
  if (providerInstances !== undefined) {
    const defaultInstance = asRecord(providerInstances.antigravity);
    if (defaultInstance !== undefined) {
      const config = asRecord(defaultInstance.config);
      if (defaultInstance.enabled === false || config?.enabled === false) {
        return false;
      }
      if (defaultInstance.enabled === true || config?.enabled === true) {
        return true;
      }
    }
    for (const entry of Object.values(providerInstances)) {
      const instance = asRecord(entry);
      if (instance?.driver !== "antigravity") {
        continue;
      }
      const config = asRecord(instance.config);
      if (instance.enabled === false || config?.enabled === false) {
        continue;
      }
      if (instance.enabled === true || config?.enabled === true) {
        return true;
      }
    }
  }
  const legacyProviders = asRecord(root.providers);
  const legacyAntigravity = asRecord(legacyProviders?.antigravity);
  return legacyAntigravity?.enabled === true;
}

export const readOfficialSecret = Effect.fn("reader.officialCredentials.readOfficialSecret")(
  function* (
    name: string,
    readerStateDir: string,
  ): Effect.fn.Return<Option.Option<Uint8Array>, never, FileSystem.FileSystem | Path.Path> {
    if (!isValidSecretName(name) || isLocalOnlySecretName(name)) {
      return Option.none();
    }
    const officialDir = yield* resolveOfficialT3UserdataDir(readerStateDir);
    if (officialDir === undefined) {
      return Option.none();
    }
    const pathService = yield* Path.Path;
    const secretsDir = pathService.resolve(officialDir, "secrets");
    const secretPath = pathService.resolve(secretsDir, `${name}.bin`);
    if (pathService.dirname(secretPath) !== secretsDir) {
      return Option.none();
    }
    const bytes = yield* readRegularFileBytes(secretPath);
    if (Option.isNone(bytes) || bytes.value.byteLength === 0) {
      return Option.none();
    }
    return bytes;
  },
);

export const seedReadOnlyAntigravityCredentialsIfMissing = Effect.fn(
  "reader.officialCredentials.seedReadOnlyAntigravityCredentialsIfMissing",
)(function* (
  profileDir: string,
  instanceId?: string,
  readerStateDir?: string,
): Effect.fn.Return<AntigravityCredentialSeedResult, never, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const resolvedProfileDir = pathService.resolve(profileDir);

  const derived =
    instanceId !== undefined && readerStateDir !== undefined
      ? {
          profileKey: yield* Effect.promise(() => sha256Hex(instanceId)),
          readerStateDir,
        }
      : parseAntigravityProfilePath(pathService, resolvedProfileDir);

  if (derived === undefined) {
    return { seeded: false, copiedFiles: [] };
  }

  const officialDir = yield* resolveOfficialT3UserdataDir(derived.readerStateDir);
  if (officialDir === undefined) {
    return { seeded: false, copiedFiles: [] };
  }

  const officialProfileDir = pathService.join(
    officialDir,
    "providers",
    "antigravity",
    derived.profileKey,
  );
  if (
    normalizePathForComparison(pathService, platform, resolvedProfileDir) ===
    normalizePathForComparison(pathService, platform, officialProfileDir)
  ) {
    return { seeded: false, copiedFiles: [] };
  }

  // Never overwrite credentials that already exist in Reader's isolated profile.
  const existingChecks = yield* Effect.forEach(
    ANTIGRAVITY_PROFILE_SUBDIRS.flatMap((subdir) =>
      ANTIGRAVITY_CREDENTIAL_FILES.map((fileName) =>
        subdir.length > 0
          ? pathService.join(resolvedProfileDir, subdir, fileName)
          : pathService.join(resolvedProfileDir, fileName),
      ),
    ),
    (candidatePath) =>
      readRegularFileBytes(candidatePath).pipe(
        Effect.map((bytes) => Option.isSome(bytes) && bytes.value.byteLength > 0),
      ),
  );
  if (existingChecks.some(Boolean)) {
    return { seeded: false, copiedFiles: [] };
  }

  const officialCandidates = ANTIGRAVITY_PROFILE_SUBDIRS.flatMap((subdir) =>
    ANTIGRAVITY_CREDENTIAL_FILES.map((fileName) => ({
      relativePath: subdir.length > 0 ? pathService.join(subdir, fileName) : fileName,
      fileName,
      sourcePath:
        subdir.length > 0
          ? pathService.join(officialProfileDir, subdir, fileName)
          : pathService.join(officialProfileDir, fileName),
      destPath:
        subdir.length > 0
          ? pathService.join(resolvedProfileDir, subdir, fileName)
          : pathService.join(resolvedProfileDir, fileName),
    })),
  );

  const validCredentials = (yield* Effect.forEach(officialCandidates, (candidate) =>
    readRegularFileBytes(candidate.sourcePath).pipe(
      Effect.map((bytes) =>
        Option.isSome(bytes) && isValidCredentialFileContent(candidate.fileName, bytes.value)
          ? Option.some({ ...candidate, bytes: bytes.value })
          : Option.none(),
      ),
    ),
  )).filter(Option.isSome);

  if (validCredentials.length === 0) {
    return { seeded: false, copiedFiles: [] };
  }

  const optionalSettings = (yield* Effect.forEach(ANTIGRAVITY_PROFILE_SUBDIRS, (subdir) => {
    const relativePath =
      subdir.length > 0 ? pathService.join(subdir, "settings.json") : "settings.json";
    const sourcePath = pathService.join(officialProfileDir, relativePath);
    const destPath = pathService.join(resolvedProfileDir, relativePath);
    return fs.exists(destPath).pipe(
      Effect.orElseSucceed(() => true),
      Effect.flatMap((destExists) =>
        destExists
          ? Effect.succeedNone
          : readRegularFileBytes(sourcePath).pipe(
              Effect.map((bytes) =>
                Option.isSome(bytes) && isValidCredentialFileContent("settings.json", bytes.value)
                  ? Option.some({ relativePath, destPath, bytes: bytes.value })
                  : Option.none(),
              ),
            ),
      ),
    );
  })).filter(Option.isSome);

  const filesToCopy = [
    ...validCredentials.map((entry) => entry.value),
    ...optionalSettings.map((entry) => entry.value),
  ];

  const copyCredentialFile = Effect.fnUntraced(function* (entry: {
    readonly relativePath: string;
    readonly destPath: string;
    readonly bytes: Uint8Array;
  }) {
    const destDir = pathService.dirname(entry.destPath);
    yield* fs.makeDirectory(destDir, { recursive: true, mode: 0o700 });
    if (platform !== "win32") {
      yield* fs.chmod(destDir, 0o700).pipe(Effect.ignore);
    }
    yield* fs.writeFile(entry.destPath, entry.bytes);
    if (platform !== "win32") {
      yield* fs.chmod(entry.destPath, 0o600).pipe(Effect.ignore);
    }
    return Option.some(entry.relativePath);
  });

  const copiedFiles = (yield* Effect.forEach(filesToCopy, (entry) =>
    copyCredentialFile(entry).pipe(Effect.orElseSucceed(() => Option.none<string>())),
  ))
    .filter(Option.isSome)
    .map((entry) => entry.value);

  return {
    seeded: copiedFiles.length > 0,
    copiedFiles,
  };
});

function hasExplicitAntigravityOverrideBytes(bytes: Uint8Array): boolean {
  const text = decodeUtf8Text(bytes);
  if (text === undefined) {
    return false;
  }
  const parsed = decodeLenientJson(text);
  return Option.isSome(parsed) && hasExplicitAntigravityOverride(parsed.value);
}

function isOfficialAntigravityEnabledBytes(bytes: Uint8Array): boolean {
  const text = decodeUtf8Text(bytes);
  if (text === undefined) {
    return false;
  }
  const parsed = decodeLenientJson(text);
  return Option.isSome(parsed) && isOfficialAntigravityEnabled(parsed.value);
}

export const readOfficialAntigravityEnabledFallback = Effect.fn(
  "reader.officialCredentials.readOfficialAntigravityEnabledFallback",
)(function* (
  readerStateDir: string,
): Effect.fn.Return<Option.Option<boolean>, never, FileSystem.FileSystem | Path.Path> {
  const officialDir = yield* resolveOfficialT3UserdataDir(readerStateDir);
  if (officialDir === undefined) {
    return Option.none();
  }
  const pathService = yield* Path.Path;
  const readerSettingsBytes = yield* readRegularFileBytes(
    pathService.join(readerStateDir, "settings.json"),
  );
  if (
    Option.isSome(readerSettingsBytes) &&
    hasExplicitAntigravityOverrideBytes(readerSettingsBytes.value)
  ) {
    return Option.none();
  }
  const officialSettingsBytes = yield* readRegularFileBytes(
    pathService.join(officialDir, "settings.json"),
  );
  if (
    Option.isNone(officialSettingsBytes) ||
    !isOfficialAntigravityEnabledBytes(officialSettingsBytes.value)
  ) {
    return Option.none();
  }
  return Option.some(true);
});
