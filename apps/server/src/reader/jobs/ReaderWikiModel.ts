import { type ModelSelection, type ProjectId, ReaderJobError } from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveWikiModels } from "@t3tools/shared/serverSettings";
import type { WikiModelTier } from "@taskforge-reader/core";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { ProviderInstallationGate } from "../../provider/ProviderInstallationGate.ts";
import { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { wikiSchemas, type WikiRequest } from "./wikiWriting.ts";

export type WikiModels = Record<WikiModelTier, ModelSelection>;

type WikiGenerator = (input: {
  readonly operation: "generateWiki";
  readonly outputSchema: (typeof wikiSchemas)[WikiRequest["task"]];
  readonly modelSelection: ModelSelection;
  readonly cwd: string;
  readonly prompt: string;
  readonly responseTimeout: "10 minutes";
}) => Effect.Effect<unknown, Error>;

export class ReaderWikiModel extends Context.Service<
  ReaderWikiModel,
  {
    select: (project: ProjectId, saved?: WikiModels) => Effect.Effect<WikiModels, ReaderJobError>;
    write: (model: ModelSelection, request: WikiRequest, signal: AbortSignal) => Promise<unknown>;
  }
>()("t3/reader/jobs/ReaderWikiModel") {}

export const layer = Layer.effect(
  ReaderWikiModel,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const registry = yield* ProviderInstanceRegistry;
    const providers = yield* ProviderRegistry;
    const gate = yield* ProviderInstallationGate;
    const settings = yield* ServerSettingsService;
    const unavailable = new ReaderJobError({ code: "model" });
    const select = Effect.fn("ReaderWikiModel.select")(function* (
      project: ProjectId,
      saved?: WikiModels,
    ) {
      const scoped = resolveProjectSettings(
        yield* settings.getSettings.pipe(Effect.mapError(() => unavailable)),
        project,
      ).settings;
      const selected = resolveWikiModels(
        saved
          ? {
              ...scoped,
              wikiModelSelection: saved.standard,
              wikiSimpleModelSelection: saved.simple,
              wikiComplexModelSelection: saved.complex,
            }
          : scoped,
        yield* providers.getProviders,
        project,
      );
      if (!selected) return yield* unavailable;
      for (const id of new Set(Object.values(selected).map((model) => model.instanceId))) {
        const textGeneration = (yield* registry
          .getInstance(id)
          .pipe(Effect.mapError(() => unavailable)))?.textGeneration as
          | { generateWiki?: WikiGenerator }
          | undefined;
        if (!textGeneration?.generateWiki) return yield* unavailable;
      }
      return selected;
    });
    const write = Effect.fn("ReaderWikiModel.write")(function* (
      modelSelection: ModelSelection,
      request: WikiRequest,
    ) {
      const instance = yield* registry.getInstance(modelSelection.instanceId);
      const generate = (instance?.textGeneration as { generateWiki?: WikiGenerator } | undefined)
        ?.generateWiki;
      if (!generate) return yield* unavailable;
      const cwd = yield* fs.makeTempDirectoryScoped();
      return yield* gate.execute(
        modelSelection.instanceId,
        generate({
          operation: "generateWiki",
          outputSchema: wikiSchemas[request.task],
          modelSelection,
          cwd,
          prompt: request.prompt,
          responseTimeout: "10 minutes",
        }),
      );
    });
    const run = Effect.runPromiseWith(yield* Effect.context<never>());
    return ReaderWikiModel.of({
      select,
      write: (model, request, signal) => run(Effect.scoped(write(model, request)), { signal }),
    });
  }),
);
