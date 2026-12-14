import * as Layer from "effect/Layer";
import * as ProjectionService from "./ProjectionService.ts";
import * as ReaderService from "./ReaderService.ts";

export const readerRpcMocks = Layer.merge(
  Layer.mock(ProjectionService.ProjectionService)({}),
  Layer.mock(ReaderService.ReaderService)({}),
);
