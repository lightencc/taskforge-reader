import * as ReaderWikiModel from "./jobs/ReaderWikiModel.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectionService from "./ProjectionService.ts";
import * as ReaderDatabase from "./ReaderDatabase.ts";
import * as ReaderService from "./ReaderService.ts";
import * as RefResolverReactor from "./RefResolverReactor.ts";

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const reactor = yield* RefResolverReactor.RefResolverReactor;
    yield* reactor.start();
    const reader = yield* ReaderService.ReaderService;
    yield* reader.startCodeIndexOnboarding();
  }),
).pipe(
  Layer.provide(RefResolverReactor.layer),
  Layer.provideMerge(ReaderService.layer.pipe(Layer.provide(ReaderWikiModel.layer))),
  Layer.provideMerge(ProjectionService.layer),
  Layer.provide(ReaderDatabase.layer),
  Layer.provide(ProcessRunner.layer),
  Layer.provide(ProjectionStore.layer),
);
