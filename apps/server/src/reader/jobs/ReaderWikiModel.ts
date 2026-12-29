import {
  isProviderAvailable,
  isProviderTextGenerationCapable,
  type ModelSelection,
  type ProjectId,
  ReaderJobError,
  resolveProjectProviderInstanceEnabled,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { ProviderInstallationGate } from "../../provider/ProviderInstallationGate.ts";
import { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { wikiSchemas, type WikiRequest } from "./wikiWriting.ts";

type WikiSettings = ServerSettings & {
  readonly wikiModelSelection?: ModelSelection | null;
};

type WikiGenerator = (input: {
  readonly operation: "generateWiki";
  readonly outputSchema: (typeof wikiSchemas)[WikiRequest["task"]];
  readonly modelSelection: ModelSelection;
  readonly cwd: string;
  readonly prompt: string;
  readonly responseTimeout: "10 minutes";
}) => Effect.Effect<unknown, Error>;

function wikiModelChoices(
  settings: WikiSettings,
  providers: readonly ServerProvider[],
  projectId: ProjectId | null,
) {
  return providers.flatMap((provider) => {
    const { driver, instanceId } = provider;
    if (
      (driver !== "codex" && driver !== "antigravity") ||
      !provider.enabled ||
      !provider.installed ||
      provider.auth.status === "unauthenticated" ||
      !isProviderAvailable(provider) ||
      !isProviderTextGenerationCapable(provider) ||
      !resolveProjectProviderInstanceEnabled(settings, projectId, instanceId)
    )
      return [];
    return provider.models.flatMap((model) => {
      if (
        model.supportsTextGeneration === false ||
        (driver === "antigravity" && !/^(gemini-4-)?neon$/i.test(model.slug))
      )
        return [];
      const descriptor = model.capabilities?.optionDescriptors?.find(
        (d) => d.role === "reasoning" || d.id === "reasoningEffort" || d.id === "thought_level",
      );
      const reasoning = descriptor?.type === "select" ? descriptor : undefined;
      const efforts =
        reasoning?.options.filter((o) => !reasoning.promptInjectedValues?.includes(o.id)) ?? [];
      const defaultEffort =
        efforts.find((o) => o.id === reasoning?.currentValue) ??
        efforts.find((o) => o.isDefault) ??
        efforts[0];
      return [{ instanceId, driver, model, efforts, optionId: reasoning?.id, defaultEffort }];
    });
  });
}

function resolveWikiModel(
  settings: WikiSettings,
  providers: readonly ServerProvider[],
  projectId: ProjectId | null,
): ModelSelection | null {
  const choices = wikiModelChoices(settings, providers, projectId);
  const selected = settings.wikiModelSelection ?? settings.defaultModelSelection;
  const requested = choices.find(
    (c) =>
      c.instanceId === selected?.instanceId &&
      (c.model.slug === selected.model || c.model.aliases?.includes(selected.model)),
  );
  const codex = choices.filter((c) => c.driver === "codex");
  const choice =
    requested ??
    (settings.wikiModelSelection ? undefined : (codex.find((c) => c.model.isDefault) ?? codex[0]));
  if (!choice) return null;
  const id = choice.optionId;
  const value = requested && selected?.options?.find((o) => o.id === id)?.value;
  const effort = choice.efforts.find((o) => o.id === value);
  if (settings.wikiModelSelection && selected?.options?.length && !effort) return null;
  const current = effort ?? choice.defaultEffort;
  return {
    instanceId: choice.instanceId,
    model: choice.model.slug,
    ...(id && current && { options: [{ id, value: current.id }] }),
  };
}

export class ReaderWikiModel extends Context.Service<
  ReaderWikiModel,
  {
    select: (
      project: ProjectId,
      saved?: ModelSelection,
    ) => Effect.Effect<ModelSelection, ReaderJobError>;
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
      saved?: ModelSelection,
    ) {
      const scoped = resolveProjectSettings(
        yield* settings.getSettings.pipe(Effect.mapError(() => unavailable)),
        project,
      ).settings;
      const selected = resolveWikiModel(
        saved ? { ...scoped, wikiModelSelection: saved } : scoped,
        yield* providers.getProviders,
        project,
      );
      if (!selected) return yield* unavailable;
      const textGeneration = (yield* registry
        .getInstance(selected.instanceId)
        .pipe(Effect.mapError(() => unavailable)))?.textGeneration as
        | { generateWiki?: WikiGenerator }
        | undefined;
      if (!textGeneration?.generateWiki) return yield* unavailable;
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
