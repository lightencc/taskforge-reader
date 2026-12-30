// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- This local SQLite worker is shared by the service and standalone benchmark.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import type {
  ReaderCodeIndexStatus,
  ReaderCodeQuery,
  ReaderCodeRead,
  ReaderCodeResult,
  ReaderCodeSnapshot,
  ReaderCodeSourceResult,
  ReaderSymbolWiki,
} from "@t3tools/contracts";
import { graphifyMarks } from "./graphify.ts";
import { familyOf, languageService, type Family } from "./languages.ts";
import { stageSources, startLanguageServer } from "./lsp.ts";
import {
  digest,
  dirtyPaths,
  inspectSource,
  inventory,
  manifestRevision,
  readManifestText,
  revisionLookup,
  symbolMembership,
  unchangedSources,
  isTypeScriptFamily,
  snapshotByteBudget,
  type Source,
} from "./snapshot.ts";
import { canWatchSources, maxWatchDescriptors, watchSources } from "./sourceChanges.ts";
import {
  engineVersion,
  pauseVersion,
  IndexStore,
  makeEvidence,
  snapshotId,
  type Candidate,
} from "./store.ts";
import { symbolWiki, type SemanticResult } from "./symbolWiki.ts";
import { genericSyntaxMarks, syntaxMarks } from "./syntax.ts";

const refreshMs = 20_000;
const idleMs = 120_000;
const maxWorkspaces = 24;
const buildDeadlineMs = 240_000;

type Workspace = {
  readonly root: string;
  status: ReaderCodeIndexStatus;
  accessed: number;
  requested: number;
  readonly retryLanguageServerAt: Map<Family, number>;
  languageRequest?: AbortController;
  paused: boolean;
  force: boolean;
  revision?: string;
  controller?: AbortController;
};
type Server = Awaited<ReturnType<typeof startLanguageServer>>;
type LspSession = {
  workspace: Workspace;
  id: string;
  family: Family;
  server: Server;
  ready: boolean;
  request?: AbortSignal;
  accessed: number;
};
type Operation = Parameters<Server["navigate"]>[0];
type NavigationReply = SemanticResult & {
  session?: LspSession;
  incompleteService?: ReaderCodeResult["service"];
};

const empty = (): ReaderCodeIndexStatus => ({
  state: "queued",
  snapshot: null,
  checkedAt: null,
  files: 0,
  skipped: 0,
  partial: true,
  configs: [],
  languages: [],
  graph: "typescript-ast",
  lspServer: null,
  lspMethods: [],
  issue: null,
});
const codeMethods: Partial<Record<ReaderCodeQuery["operation"], Operation>> = {
  definition: "definition",
  references: "references",
  typeDefinition: "typeDefinition",
  incomingCalls: "incomingCalls",
  outgoingCalls: "outgoingCalls",
};

function assign(workspace: Workspace, change: Partial<ReaderCodeIndexStatus>) {
  workspace.status = { ...workspace.status, ...change };
}

function parseCursor(cursor: string): { mode: "semantic" | "fallback"; offset: number } | null {
  const match = /^(semantic|fallback):(\d+)$/.exec(cursor);
  if (!match) return null;
  const offset = Number.parseInt(match[2]!, 10);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 500) return null;
  return { mode: match[1] as "semantic" | "fallback", offset };
}

export class CodeIntelligence {
  private readonly explanations = new Map<string, NonNullable<ReaderSymbolWiki["explanation"]>>();
  private readonly workspaces = new Map<string, Workspace>();
  private observed?: {
    root: string;
    snapshot: string;
    accessed: number;
    controller: AbortController;
    ready: ReturnType<typeof watchSources>;
    retryAt?: number;
    listing: string | undefined;
  };
  private active: Promise<void> | undefined;
  private lsp: LspSession | undefined;
  private closing?: Promise<void>;
  private lspRevision = 0;
  private semanticTask: Promise<unknown> | undefined;
  private readonly lifetime = new AbortController();
  private readonly janitor = setInterval(() => this.reap(), 15_000).unref();

  private readonly directory: string;

  constructor(directory: string) {
    this.directory = directory;
  }

  private stopObserving() {
    const previous = this.observed;
    if (!previous) return;
    delete this.observed;
    previous.controller.abort();
  }

  private observe(workspace: Workspace, snapshot: string, store: IndexStore) {
    const {
      root,
      status: { files, configs },
    } = workspace;
    if (!canWatchSources) return;
    if (
      this.observed?.snapshot === snapshot &&
      (!this.observed.retryAt || Date.now() < this.observed.retryAt)
    ) {
      this.observed.accessed = Date.now();
      return this.observed;
    }
    this.stopObserving();
    if (files + configs.length + 2 > maxWatchDescriptors) return;
    const controller = new AbortController();
    this.observed = {
      root,
      snapshot,
      accessed: Date.now(),
      controller,
      listing: undefined,
      ready: watchSources(root, store.paths(), configs, controller.signal),
    };
    return this.observed;
  }

  private async verifySymbol(
    workspace: Workspace,
    snapshot: ReaderCodeSnapshot,
    store: IndexStore,
    paths: string[],
    details: boolean,
    signal: AbortSignal,
  ) {
    const { root } = workspace;
    async function verify(
      manifest: Awaited<ReturnType<typeof inventory>> | undefined,
      full: boolean,
    ) {
      if (manifest) {
        if (
          manifest.commit !== snapshot.commit ||
          paths.some((path) => !manifest.tracked.has(path))
        )
          return false;
        if (details && workspace.revision !== (await manifestRevision(root, manifest)))
          return false;
      }
      if (full && !(await unchangedSources(root, store.paths(), signal))) return false;
      const checks = await Promise.all(
        paths.map(async (path) => {
          const source = store.source(path);
          return source && matches(root, source);
        }),
      );
      return checks.every(Boolean);
    }
    signal.throwIfAborted();
    if (
      workspace.paused ||
      workspace.status.state !== "ready" ||
      workspace.status.snapshot !== snapshot
    )
      return false;
    if (!details) return verify(await inventory(root, signal, paths), false);
    const observed = this.observe(workspace, snapshot.id, store);
    const watch = await observed?.ready;
    if (observed && !watch) observed.retryAt ??= Date.now() + 5_000;
    signal.throwIfAborted();
    if (observed && watch?.current()) {
      const { manifest, stamp } = await symbolMembership(root, signal, observed.listing);
      if (!(await verify(manifest, false))) return false;
      if (watch.current()) {
        observed.listing = stamp;
        return true;
      }
    }
    // A different workspace, a lost registration or any event invalidates the whole proof.
    if (observed && this.observed === observed && watch) this.stopObserving();
    return verify(await inventory(root, signal), true);
  }

  private cache(root: string, version = engineVersion) {
    return NodePath.join(this.directory, digest(root + "\0" + version));
  }

  private openStore(root: string, readOnly = false) {
    return new IndexStore(this.cache(root) + ".sqlite", readOnly);
  }

  private workspace(root: string) {
    let workspace = this.workspaces.get(root);
    if (workspace) return workspace;
    if (this.workspaces.size >= maxWorkspaces) return;
    workspace = {
      root,
      status: empty(),
      requested: 0,
      retryLanguageServerAt: new Map(),
      accessed: Date.now(),
      paused: false,
      force: false,
    };
    this.workspaces.set(root, workspace);
    return workspace;
  }

  private enqueue(workspace: Workspace) {
    if (
      this.lifetime.signal.aborted ||
      workspace.paused ||
      workspace.controller ||
      workspace.requested
    )
      return;
    workspace.requested = Date.now();
    assign(workspace, { state: "queued" });
    this.kick();
  }

  private kick() {
    if (this.active || this.lifetime.signal.aborted) return;
    const workspace = [...this.workspaces.values()]
      .filter((entry) => entry.requested && !entry.paused)
      .sort((a, b) => a.requested - b.requested)[0];
    if (!workspace) return;
    workspace.requested = 0;
    const controller = new AbortController();
    workspace.controller = controller;
    const signal = AbortSignal.any([
      controller.signal,
      this.lifetime.signal,
      AbortSignal.timeout(buildDeadlineMs),
    ]);
    this.active = this.build(workspace, signal)
      .catch(() => {
        const canceled = controller.signal.aborted || this.lifetime.signal.aborted;
        assign(workspace, {
          state: workspace.paused ? "paused" : canceled ? "stale" : "error",
          issue: signal.aborted
            ? null
            : workspace.status.phase === "inventory"
              ? "inventory"
              : workspace.status.phase === "storage" || workspace.status.phase === "publish"
                ? "storage"
                : null,
          timedOut: !canceled && signal.aborted,
        });
      })
      .finally(() => {
        delete workspace.controller;
        this.active = undefined;
        this.kick();
      });
  }

  private async build(workspace: Workspace, signal: AbortSignal) {
    const root = workspace.root;
    assign(workspace, {
      state: "indexing",
      issue: null,
      phase: "storage",
      timedOut: false,
      inspected: 0,
    });
    await NodeFSP.mkdir(this.directory, { recursive: true, mode: 0o700 });
    const pause = await NodeFSP.stat(this.cache(root, pauseVersion) + ".paused").then(
      () => true,
      () => false,
    );
    if (pause || workspace.paused) {
      workspace.paused = true;
      assign(workspace, { state: "paused", issue: null });
      return;
    }
    assign(workspace, { phase: "inventory" });
    const manifest = await inventory(root, signal);
    assign(workspace, {
      phase: "storage",
      candidates: manifest.candidates,
      overFileLimit: manifest.candidates - manifest.files.length,
    });
    const store = this.openStore(root);
    try {
      const oldHeader = store.header();
      const previous = new Map(store.paths().map((source) => [source.path, source]));
      const current: Source[] = [];
      let bytes = 0;
      let changed = workspace.force || !oldHeader;
      let skipped = 0;
      let overByteLimit = 0;
      assign(workspace, { phase: "sources" });
      store.begin();
      try {
        for (const [index, path] of manifest.files.entries()) {
          signal.throwIfAborted();
          if (index % 32 === 0) {
            assign(workspace, { inspected: index });
            await NodeTimersPromises.setImmediate(undefined, { signal });
          }
          const old = previous.get(path);
          const inspected = await inspectSource(
            root,
            path,
            workspace.force ? undefined : old,
          ).catch((error: NodeJS.ErrnoException) => {
            if (["ENOENT", "ENOTDIR", "ELOOP", "EACCES", "EPERM"].includes(error.code ?? ""))
              return null;
            throw error;
          });
          if (!inspected || bytes + inspected.source.bytes > snapshotByteBudget) {
            if (inspected) overByteLimit++;
            skipped++;
            continue;
          }
          const { source } = inspected;
          bytes += source.bytes;
          current.push(source);
          previous.delete(path);
          if (inspected.text !== undefined && (workspace.force || source.hash !== old?.hash)) {
            store.put(source, inspected.text);
            if (isTypeScriptFamily(source.language)) store.marks(syntaxMarks(path, inspected.text));
            else store.marks(genericSyntaxMarks(path, inspected.text, source.language));
            changed = true;
          } else if (old?.fingerprint !== source.fingerprint) {
            store.touch(source);
          }
        }
        for (const path of previous.keys()) store.remove(path);
        changed ||= previous.size > 0;
        assign(workspace, { inspected: manifest.files.length, overByteLimit });
        const graphRequested = NodePath.isAbsolute(process.env.T3_READER_GRAPHIFY ?? "");
        let graph = oldHeader?.graph ?? "typescript-ast";
        if (changed || graphRequested !== oldHeader?.graphRequested) {
          store.removeGraphify();
          graph = "typescript-ast";
          if (graphRequested && current.length) {
            assign(workspace, { phase: "graph" });
            let stage;
            try {
              stage = await stageSources(store.sources(), signal);
              const allowed = new Set(current.map((source) => source.path));
              const marks = await graphifyMarks(stage.root, signal);
              if (marks) {
                store.marks(marks.filter((mark) => allowed.has(mark.path)));
                graph = "graphify+typescript-ast";
              }
            } catch {
              signal.throwIfAborted();
              store.removeGraphify();
              graph = "graphify-unavailable";
            } finally {
              await stage?.close();
            }
          }
        }
        signal.throwIfAborted();
        assign(workspace, { phase: "publish" });
        // Recheck membership before publication when work may have spanned a checkout.
        {
          const after = await inventory(root, signal);
          if (
            after.commit !== manifest.commit ||
            after.tracked.size !== manifest.tracked.size ||
            [...manifest.tracked].some(([path, blob]) => after.tracked.get(path) !== blob)
          ) {
            assign(workspace, { state: "stale", issue: "changed" });
            store.rollback();
            return;
          }
        }
        current.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
        const revision = await manifestRevision(root, manifest);
        const snapshot = snapshotId(root, manifest.commit, current, graph, [revision]);
        const partial = manifest.capped || skipped > 0;
        const languageCounts = store.languageCounts(manifest.counts);
        const checkedAt = Date.now();
        signal.throwIfAborted();
        store.publish({
          snapshot,
          checkedAt,
          graph,
          graphRequested,
          configs: manifest.configs,
          skipped,
          partial,
        });
        if (this.observed?.root === root && this.observed.snapshot !== snapshot.id)
          this.stopObserving();
        workspace.revision = revision;
        workspace.force = false;
        if (workspace.status.snapshot?.id !== snapshot.id) {
          workspace.retryLanguageServerAt.clear();
          if (this.lsp?.workspace === workspace) void this.stopLanguageServer();
        }
        const lsp =
          this.lsp?.workspace === workspace && this.lsp.id === snapshot.id && this.lsp.ready
            ? this.lsp
            : undefined;
        assign(workspace, {
          state: "ready",
          phase: null,
          snapshot,
          checkedAt,
          graph,
          configs: manifest.configs,
          skipped,
          partial,
          files: current.length,
          issue: workspace.retryLanguageServerAt.size ? "lsp" : null,
          lspServer: lsp?.server.server ?? null,
          lspMethods: lsp?.server.supported ?? [],
          languages: languageCounts.map(({ id, ...counts }) => {
            const service = languageService(id, root, manifest.configs);
            const ready = service && lsp?.family === service.family;
            const failed = service?.command && workspace.retryLanguageServerAt.has(service.family);
            return {
              id,
              ...counts,
              lsp: !service
                ? "unsupported"
                : ready
                  ? "available"
                  : service.command && !failed
                    ? "configured"
                    : "unavailable",
              ...(service
                ? {
                    service: ready
                      ? { ...service.info, state: "ready" }
                      : failed
                        ? { ...service.info, state: "failed" }
                        : service.info,
                  }
                : {}),
            };
          }),
        });
      } catch (error) {
        store.rollback();
        throw error;
      }
    } finally {
      store.close();
    }
  }

  onboard(roots: readonly string[]) {
    for (const root of roots) {
      if (this.workspaces.size >= maxWorkspaces) break;
      if (this.workspaces.has(root)) continue;
      const workspace = this.workspace(root);
      if (workspace) this.enqueue(workspace);
    }
  }

  status(root: string) {
    const workspace = this.workspace(root);
    if (!workspace)
      return { ...empty(), state: "error", issue: "capacity" } satisfies ReaderCodeIndexStatus;
    workspace.accessed = Date.now();
    if (
      workspace.status.state === "queued" ||
      workspace.status.state === "stale" ||
      (workspace.status.state === "ready" &&
        Date.now() - (workspace.status.checkedAt ?? 0) > refreshMs)
    ) {
      this.enqueue(workspace);
    }
    return workspace.status;
  }

  async action(root: string, action: "rebuild" | "pause" | "resume") {
    const workspace = this.workspace(root);
    if (!workspace) return this.status(root);
    workspace.accessed = Date.now();
    await NodeFSP.mkdir(this.directory, { recursive: true, mode: 0o700 });
    const marker = this.cache(root, pauseVersion) + ".paused";
    if (this.observed?.root === root) this.stopObserving();
    if (action === "pause") {
      workspace.paused = true;
      workspace.requested = 0;
      workspace.controller?.abort();
      const handle = await NodeFSP.open(marker, "a", 0o600);
      await handle.close();
      assign(workspace, { state: "paused", issue: null });
    } else {
      await NodeFSP.rm(marker, { force: true });
      workspace.paused = false;
      workspace.force ||= action === "rebuild";
      if (workspace.controller) {
        // Queue behind the in-flight transaction; it must roll back first.
        workspace.controller.abort();
        workspace.requested = Date.now();
        assign(workspace, { state: "queued", issue: null });
      } else {
        this.enqueue(workspace);
      }
    }
    if (action !== "resume") {
      if (workspace.languageRequest) {
        workspace.languageRequest.abort();
        await this.semanticTask?.catch(() => {});
      }
      if (this.lsp?.workspace === workspace && !this.semanticTask) await this.stopLanguageServer();
    }
    return workspace.status;
  }

  async settle() {
    while (this.active) await this.active;
  }

  private reap() {
    const now = Date.now();
    if (this.observed && now - this.observed.accessed > idleMs) this.stopObserving();
    for (const [root, workspace] of this.workspaces)
      if (!workspace.controller && !workspace.requested && now - workspace.accessed > idleMs)
        this.workspaces.delete(root);
    if (this.lsp && !this.semanticTask && now - this.lsp.accessed > idleMs)
      this.semanticTask = this.stopLanguageServer().finally(() => {
        this.semanticTask = undefined;
      });
  }

  private languageState(
    workspace: Workspace,
    family: Family,
    state: "ready" | "configured" | "failed",
  ) {
    if (state === "failed") workspace.retryLanguageServerAt.set(family, Date.now() + 30_000);
    else workspace.retryLanguageServerAt.delete(family);
    const server = state === "ready" ? this.lsp?.server : undefined;
    assign(workspace, {
      issue:
        state === "failed"
          ? "lsp"
          : workspace.status.issue === "lsp"
            ? null
            : workspace.status.issue,
      lspRevision: ++this.lspRevision,
      lspServer: server?.server ?? null,
      lspMethods: server?.supported ?? [],
      languages: workspace.status.languages.map((language) =>
        familyOf(language.id) === family && language.service
          ? {
              ...language,
              lsp:
                state === "ready" ? "available" : state === "failed" ? "unavailable" : "configured",
              service: { ...language.service, state },
            }
          : language,
      ),
    });
  }

  private async stopLanguageServer(failed = false) {
    const session = this.lsp;
    if (!session) return this.closing;
    this.lsp = undefined;
    const { workspace, family, id } = session;
    if (workspace.status.snapshot?.id === id)
      this.languageState(workspace, family, failed ? "failed" : "configured");
    this.closing = session.server.close().catch(() => {});
    await this.closing;
  }

  private async semantic(
    store: IndexStore,
    workspace: Workspace,
    snapshot: string,
    input: ReaderCodeQuery,
    method: Operation,
    requestSignal: AbortSignal,
    entry = input.at?.path,
  ): Promise<NavigationReply> {
    if (!input.at || !entry) return { state: "not-requested", candidates: [] };
    const source = store.source(input.at.path);
    if (!source) return { state: "unsupported", candidates: [] };
    const service = languageService(
      source.language,
      workspace.root,
      workspace.status.configs,
      source.path,
    );
    if (!service) return { state: "unsupported", candidates: [] };
    const { family, command } = service;
    if (
      !command ||
      workspace.paused ||
      workspace.status.snapshot?.id !== snapshot ||
      Date.now() < (workspace.retryLanguageServerAt.get(family) ?? 0)
    )
      return { state: "unavailable", candidates: [] };
    if (this.semanticTask) return { state: "busy", candidates: [] };
    workspace.languageRequest = new AbortController();
    const signal = AbortSignal.any([requestSignal, workspace.languageRequest.signal]);
    const run = async (): Promise<NavigationReply> => {
      let session: LspSession | undefined;
      try {
        const previous = this.lsp;
        const scope = previous?.server.scope;
        if (
          previous?.workspace !== workspace ||
          previous.id !== snapshot ||
          previous.family !== family ||
          (scope && scope !== entry && scope !== NodePath.posix.dirname(entry) + "/*")
        ) {
          await this.stopLanguageServer();
          const manifests =
            family === "typescript"
              ? undefined
              : (
                  await Promise.all(
                    workspace.status.configs.map(async (path) => {
                      const text = await readManifestText(workspace.root, path);
                      return text !== null ? { path, text } : null;
                    }),
                  )
                ).filter((item): item is { path: string; text: string } => item !== null);
          const stage = await stageSources(store.sources(), signal, family, entry, manifests);
          const server = await startLanguageServer(stage, signal, command, family);
          if (workspace.status.snapshot?.id !== snapshot) {
            await server.close();
            return { state: "unavailable", candidates: [] };
          }
          const created: LspSession = {
            workspace,
            id: snapshot,
            family,
            accessed: Date.now(),
            server,
            ready: false,
          };
          this.lsp = created;
          server.disconnected.addEventListener(
            "abort",
            () => {
              if (this.lsp === created) void this.stopLanguageServer(!created.request?.aborted);
            },
            { once: true },
          );
        }
        session = this.lsp!;
        session.request = signal;
        signal.throwIfAborted();
        session.server.disconnected.throwIfAborted();
        session.accessed = Date.now();
        const { navigate, supported } = session.server;
        if (!supported.includes(method)) return { state: "unsupported", candidates: [] };
        let incomplete = false;
        const lookup = () =>
          navigate(method, source, input.at!.line, input.at!.column, signal, () => {
            incomplete = true;
          });
        let locations = await lookup();
        // typescript-language-server can reply before tsserver has loaded the first opened project.
        if (!session.ready && family === "typescript" && locations?.length === 0)
          locations = await lookup();
        signal.throwIfAborted();
        if (this.lsp !== session || workspace.status.snapshot?.id !== snapshot)
          return { state: "unavailable", candidates: [] };
        if (!locations) return { state: "unsupported", candidates: [] };
        if (!session.ready) {
          session.ready = true;
          this.languageState(workspace, family, "ready");
        }
        const candidates = locations.map((location): Candidate => {
          const unverified = method === "outgoingCalls" && !location.callSite;
          return {
            ...location,
            provenance: "lsp",
            confidence: unverified ? "inferred" : "semantic",
            relation: unverified ? "candidate" : method,
          };
        });
        candidates.sort(
          (a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.column - b.column,
        );
        return {
          state: "used",
          session,
          candidates,
          ...(incomplete
            ? { incompleteService: { ...service.info, state: "incomplete" as const } }
            : {}),
          ...(session.server.scope ? { scope: session.server.scope } : {}),
        };
      } catch {
        if (session && this.lsp === session) await this.stopLanguageServer(!signal.aborted);
        else if (!session && workspace.status.snapshot?.id === snapshot)
          this.languageState(workspace, family, signal.aborted ? "configured" : "failed");
        requestSignal.throwIfAborted();
        return { state: "unavailable", candidates: [] };
      } finally {
        if (session) delete session.request;
      }
    };
    const task = run();
    this.semanticTask = task;
    try {
      return await task;
    } finally {
      delete workspace.languageRequest;
      this.semanticTask = undefined;
    }
  }

  private async queryStatus(root: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const status = this.status(root);
    const workspace = this.workspaces.get(root);
    const build = this.active;
    if (status.state !== "indexing" || !workspace?.controller || !build) return status;
    // Only this caller times out. The shared build and subsequent queued roots keep running.
    const timer = new AbortController();
    try {
      await Promise.race([
        build,
        NodeTimersPromises.setTimeout(1500, undefined, {
          signal: AbortSignal.any([signal, timer.signal]),
        }),
      ]);
      signal.throwIfAborted();
      return workspace.status;
    } finally {
      timer.abort();
    }
  }

  async query(
    root: string,
    input: ReaderCodeQuery,
    requestSignal: AbortSignal,
    references: "exact" | "allow-text" = "exact",
  ): Promise<ReaderCodeResult> {
    const signal = AbortSignal.any([
      requestSignal,
      this.lifetime.signal,
      AbortSignal.timeout(30_000),
    ]);
    const status = await this.queryStatus(root, signal);
    const result = await this.queryOnce(root, input, signal, status, references);
    // An unchanged refresh can start and even finish while the language server responds.
    // Retry once with the original snapshot constraint after the first store has closed.
    const next = result.status;
    if (
      (input.operation === "symbolWiki" || input.includeRevision) &&
      result.coverage === "unavailable" &&
      (next.state === "indexing" ||
        (next.state === "ready" &&
          next.snapshot !== status.snapshot &&
          next.snapshot?.id === status.snapshot?.id))
    ) {
      signal.throwIfAborted();
      const workspace = this.workspaces.get(root)!;
      if (workspace.controller) await this.active;
      signal.throwIfAborted();
      return this.queryOnce(root, input, signal, workspace.status, references);
    }
    return result;
  }

  private async queryOnce(
    root: string,
    input: ReaderCodeQuery,
    signal: AbortSignal,
    status: ReaderCodeIndexStatus,
    references: "exact" | "allow-text",
    syntaxOnly = false,
  ): Promise<ReaderCodeResult> {
    const emptyResult: ReaderCodeResult = {
      status,
      coverage: "unavailable",
      reason:
        status.state === "indexing" || status.state === "queued"
          ? "pending"
          : status.state !== "ready"
            ? "unavailable"
            : input.snapshot && input.snapshot !== status.snapshot?.id
              ? "snapshot"
              : "invalid",
      semantic: "not-requested",
      evidence: [],
      nextOffset: null,
      nextCursor: null,
    };
    const parsedCursor = input.cursor !== undefined ? parseCursor(input.cursor) : null;
    if (
      status.state !== "ready" ||
      !status.snapshot ||
      (input.snapshot && input.snapshot !== status.snapshot.id) ||
      (((input.offset ?? 0) > 0 || input.cursor !== undefined) && !input.snapshot) ||
      (input.cursor !== undefined && parsedCursor === null)
    )
      return emptyResult;
    const query = input.query.trim();
    if (
      !query ||
      (input.operation === "text" && (Array.from(query).length < 3 || /[\r\n\0]/.test(query)))
    )
      return emptyResult;
    signal.throwIfAborted();
    const workspace = this.workspaces.get(root)!;
    const store = this.openStore(root, true);
    try {
      if (store.header()?.snapshot.id !== status.snapshot.id)
        return { ...emptyResult, reason: "snapshot" };
      const offset = input.offset ?? 0;
      const limit = input.limit ?? 10;
      const method = codeMethods[input.operation];
      const origin = input.at ? store.source(input.at.path) : undefined;
      if (origin && !(await matches(root, origin))) {
        if (workspace.status.snapshot !== status.snapshot || workspace.status.state !== "ready")
          return { ...emptyResult, status: workspace.status };
        if (this.observed?.root === root) this.stopObserving();
        assign(workspace, { state: "stale", issue: "changed" });
        return { ...emptyResult, status: workspace.status, reason: "snapshot" };
      }
      const snapshot = status.snapshot;
      let owner: LspSession | undefined;
      let incompleteService: ReaderCodeResult["service"];
      const navigate = async (operation: Operation, at = input.at): Promise<SemanticResult> => {
        if (syntaxOnly || (owner && owner !== this.lsp))
          return { state: "unavailable", candidates: [] };
        const reply = await this.semantic(
          store,
          workspace,
          snapshot.id,
          at ? { ...input, at } : input,
          operation,
          signal,
          origin?.path,
        );
        owner ??= reply.session;
        incompleteService ??= reply.incompleteService;
        return reply;
      };
      if (input.operation === "symbolWiki") {
        let onDemandOrigin: (Source & { text: string }) | undefined;
        if (!origin && input.at) {
          const inspected = await inspectSource(root, input.at.path).catch(() => null);
          if (inspected?.text !== undefined) {
            onDemandOrigin = { ...inspected.source, text: inspected.text };
          }
        }
        const effectiveOrigin = origin ?? onDemandOrigin;
        const result = await symbolWiki(
          store,
          snapshot,
          status.configs,
          input,
          signal,
          navigate,
          this.explanations,
          onDemandOrigin,
        );
        const paths = new Set([
          ...(origin ? [origin.path] : []),
          ...result.evidence.filter((item) => store.source(item.path)).map((item) => item.path),
        ]);
        if (result.wiki && store.source(result.wiki.definition.path))
          paths.add(result.wiki.definition.path);
        const valid = await this.verifySymbol(
          workspace,
          snapshot,
          store,
          [...paths],
          input.symbol?.phase === "details",
          signal,
        );
        const onDemandValid = !onDemandOrigin || (await matches(root, onDemandOrigin));
        signal.throwIfAborted();
        if (workspace.status.state !== "ready" || workspace.status.snapshot !== snapshot)
          return { ...emptyResult, status: workspace.status };
        if (!valid || !onDemandValid) {
          if (this.observed?.root === root) this.stopObserving();
          assign(workspace, { state: "stale", issue: "changed" });
          return { ...emptyResult, status: workspace.status };
        }
        // A Wiki consists of several requests. Never mix a defunct instance with current evidence.
        if (owner && this.lsp !== owner)
          return this.queryOnce(root, input, signal, workspace.status, references, true);
        const service = workspace.status.languages.find(
          (item) => item.id === effectiveOrigin?.language,
        )?.service;
        return {
          ...result,
          status: workspace.status,
          nextOffset: null,
          ...(service && result.service?.state === "configured" ? { service } : {}),
          ...(incompleteService ? { service: incompleteService } : {}),
        };
      }
      const semantic: SemanticResult = method
        ? await navigate(method)
        : { state: "not-requested" as const, candidates: [] };
      if (
        workspace.status.state !== "ready" ||
        workspace.status.snapshot?.id !== status.snapshot.id
      )
        return { ...emptyResult, status: workspace.status, reason: "snapshot" };
      const exactReferences = input.operation === "references" && references === "exact";
      const hasSemantic =
        semantic.state === "used" &&
        (exactReferences || semantic.candidates.some((hit) => store.source(hit.path)));
      const mode: "semantic" | "fallback" = hasSemantic ? "semantic" : "fallback";
      const effectiveOffset =
        parsedCursor !== null ? (parsedCursor.mode === mode ? parsedCursor.offset : 0) : offset;
      let hits: Candidate[];
      if (hasSemantic) {
        const ranked = new Map<string, Candidate>();
        const add = (hit: Candidate) => {
          const key = JSON.stringify([hit.path, hit.line, hit.column, hit.callSite]);
          if (!ranked.has(key)) ranked.set(key, hit);
        };
        for (const hit of semantic.candidates) {
          if (store.source(hit.path)) add(hit);
        }
        const window = effectiveOffset + limit + 1;
        // Text matches can be comments or different symbols with the same name.
        if (input.operation !== "references" && ranked.size < window) {
          for (const hit of store.query(input.operation, query, 0, window)) add(hit);
        }
        hits = [...ranked.values()].slice(effectiveOffset, window);
      } else {
        hits = store.query(input.operation, query, effectiveOffset, limit + 1);
      }
      const evidence = [];
      const manifest = await inventory(root, signal, [
        ...hits.map((hit) => hit.path),
        ...(origin ? [origin.path] : []),
      ]);
      const page = hits.slice(0, limit);
      const dirtyHash =
        input.includeRevision && page.length
          ? await revisionLookup(
              root,
              status.snapshot.commit,
              page.map((hit) => hit.path),
              signal,
            )
          : undefined;
      // An unreturned dependency can change a binding, even on an empty page.
      const paths = new Set(page.map((hit) => hit.path));
      if (origin) paths.add(origin.path);
      const valid = await this.verifySymbol(
        workspace,
        snapshot,
        store,
        [...paths],
        semantic.state === "used",
        signal,
      );
      signal.throwIfAborted();
      if (workspace.status.state !== "ready" || workspace.status.snapshot !== snapshot)
        return { ...emptyResult, status: workspace.status };
      if (
        !valid ||
        (origin && (!manifest.tracked.has(origin.path) || !(await matches(root, origin)))) ||
        manifest.commit !== status.snapshot.commit
      ) {
        if (this.observed?.root === root) this.stopObserving();
        assign(workspace, { state: "stale", issue: "changed" });
        return { ...emptyResult, status: workspace.status, reason: "snapshot" };
      }
      const observedText = new Map<string, string>();
      for (const hit of page) {
        if (!observedText.has(hit.path)) {
          const source = store.source(hit.path);
          if (source) observedText.set(hit.path, source.text);
        }
      }
      const dirty = await dirtyPaths(
        root,
        signal,
        page.map((hit) => hit.path),
        status.snapshot.commit,
        observedText,
      );
      if (owner && this.lsp !== owner)
        return this.queryOnce(root, input, signal, workspace.status, references, true);
      for (const hit of page) {
        signal.throwIfAborted();
        const source = store.source(hit.path);
        if (!source) continue;
        if (!manifest.tracked.has(hit.path) || !(await matches(root, source))) {
          assign(workspace, { state: "stale", issue: "changed" });
          return { ...emptyResult, status: workspace.status, reason: "snapshot" };
        }
        const item = makeEvidence(source, hit, 1, dirty.has(hit.path));
        if (item) evidence.push(dirtyHash ? { ...item, dirtyHash: dirtyHash(source) } : item);
      }
      if ((await inventory(root, signal, [])).commit !== status.snapshot.commit) {
        assign(workspace, { state: "stale", issue: "changed" });
        return { ...emptyResult, status: workspace.status, reason: "snapshot" };
      }
      if (
        workspace.status.state !== "ready" ||
        workspace.status.snapshot?.id !== status.snapshot.id
      )
        return { ...emptyResult, status: workspace.status, reason: "snapshot" };
      const nextOffset =
        hits.length > limit && effectiveOffset + limit <= 500 ? effectiveOffset + limit : null;
      return {
        status: workspace.status,
        semantic: semantic.state,
        ...(incompleteService ? { service: incompleteService } : {}),
        ...(evidence.length === 0 ? { reason: incompleteService ? "unavailable" : "empty" } : {}),
        ...(semantic.scope ? { semanticScope: semantic.scope } : {}),
        evidence,
        coverage:
          incompleteService && !evidence.length
            ? "unavailable"
            : (hasSemantic && !evidence.length) ||
                evidence.some((hit) => hit.confidence === "semantic")
              ? "semantic-partial"
              : evidence.some((hit) => hit.provenance !== "full-text")
                ? "syntax-candidates"
                : evidence.length || input.operation === "text" || input.operation === "references"
                  ? "indexed-text"
                  : "syntax-candidates",
        ...(semantic.state === "used" && !hasSemantic
          ? { fallbackReason: "no-semantic-hit" as const }
          : semantic.state === "used" &&
              evidence.length > 0 &&
              !evidence.some((hit) => hit.provenance === "lsp")
            ? { fallbackReason: "semantic-page-exhausted" as const }
            : semantic.state !== "used" && semantic.state !== "not-requested"
              ? { fallbackReason: semantic.state }
              : {}),
        ...(hits.length > limit && nextOffset === null ? { pageLimitReached: true } : {}),
        nextOffset,
        nextCursor: nextOffset !== null ? `${mode}:${nextOffset}` : null,
      };
    } finally {
      store.close();
    }
  }

  async read(
    root: string,
    input: ReaderCodeRead,
    signal: AbortSignal,
  ): Promise<ReaderCodeSourceResult> {
    const status = await this.queryStatus(root, signal);
    const unavailable: ReaderCodeSourceResult = {
      status,
      evidence: null,
      text: null,
      reason:
        status.state === "indexing" || status.state === "queued"
          ? "pending"
          : status.state !== "ready"
            ? "unavailable"
            : status.snapshot?.id !== input.snapshot
              ? "snapshot"
              : "range",
    };
    if (status.state !== "ready" || status.snapshot?.id !== input.snapshot) return unavailable;
    const store = this.openStore(root, true);
    try {
      if (store.header()?.snapshot.id !== input.snapshot)
        return { ...unavailable, reason: "snapshot" };
      const source = store.source(input.path);
      if (!source) return unavailable;
      const manifest = await inventory(root, signal, [source.path]);
      if (
        manifest.commit !== status.snapshot.commit ||
        !manifest.tracked.has(source.path) ||
        !(await matches(root, source))
      ) {
        const workspace = this.workspaces.get(root)!;
        assign(workspace, { state: "stale", issue: "changed" });
        return { ...unavailable, status: workspace.status, reason: "snapshot" };
      }
      const limit = Math.min(30, (input.endLine ?? input.startLine) - input.startLine + 1);
      if (limit < 1) return unavailable;
      const dirty = await dirtyPaths(
        root,
        signal,
        [source.path],
        status.snapshot.commit,
        new Map([[source.path, source.text]]),
      );
      const workspace = this.workspaces.get(root)!;
      if (
        !(await matches(root, source)) ||
        (await inventory(root, signal, [])).commit !== status.snapshot.commit
      ) {
        assign(workspace, { state: "stale", issue: "changed" });
        return { ...unavailable, status: workspace.status, reason: "snapshot" };
      }
      if (workspace.status.state !== "ready" || workspace.status.snapshot?.id !== input.snapshot)
        return { ...unavailable, status: workspace.status, reason: "snapshot" };
      const evidence = makeEvidence(
        source,
        {
          path: source.path,
          column: 1,
          name: "",
          relation: "",
          line: input.startLine,
          provenance: "full-text",
          confidence: "text",
        },
        limit,
        dirty.has(source.path),
      );
      if (!evidence) return unavailable;
      const text = source.text
        .split(/\r\n?|\n/)
        .slice(evidence.startLine - 1, evidence.endLine)
        .join("\n");
      return text.length <= 8_000 ? { status, evidence, text } : unavailable;
    } finally {
      store.close();
    }
  }

  async close() {
    clearInterval(this.janitor);
    this.lifetime.abort();
    this.stopObserving();
    await this.active;
    await this.semanticTask;
    await this.stopLanguageServer();
  }
}

async function matches(root: string, source: Source) {
  // A live memory mapping can change readable bytes before its first metadata event.
  return (await inspectSource(root, source.path).catch(() => null))?.source.hash === source.hash;
}
