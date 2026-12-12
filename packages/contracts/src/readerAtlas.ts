import * as Schema from "effect/Schema";
import { ReaderModelInput } from "./readerModel.ts";

const strings = Schema.Array(Schema.String);
export const ReaderAtlas = Schema.Struct({
  head: Schema.String,
  branch: Schema.String,
  dirty: Schema.Boolean,
  shallow: Schema.Boolean,
  project: Schema.String,
  overview: Schema.String,
  stack: strings,
  totalFiles: Schema.Int,
  commits: Schema.Int,
  modules: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      summary: Schema.String,
      layer: Schema.Literals(["interface", "service", "domain", "storage", "integration", "other"]),
      files: Schema.Int,
      imports: strings,
    }),
  ),
  sources: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      module: Schema.String,
      kind: Schema.Literals(["source", "test", "decision", "document", "config"]),
      title: Schema.String,
      summary: Schema.String,
      line: Schema.Int,
      snippet: Schema.String,
      symbols: strings,
      imports: strings,
    }),
  ),
  history: Schema.Array(
    Schema.Struct({
      period: Schema.String,
      count: Schema.Int,
      changes: Schema.Array(
        Schema.Struct({
          sha: Schema.String,
          hasParent: Schema.Boolean,
          date: Schema.String,
          subject: Schema.String,
          paths: strings,
        }),
      ),
    }),
  ),
});
export type ReaderAtlas = typeof ReaderAtlas.Type;

const subject = Schema.NonEmptyString.check(Schema.isMaxLength(320));
export const ReaderMemory = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,90}$/)),
  title: subject,
  body: Schema.NonEmptyString.check(Schema.isMaxLength(64000)),
  kind: Schema.Literals(["topic", "question", "decision", "handoff", "review"]),
  head: Schema.String.check(Schema.isPattern(/^[a-f0-9]{40,64}$/)),
  path: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1024))),
  createdAt: Schema.Int,
});
export type ReaderMemory = typeof ReaderMemory.Type;
export const ReaderAtlasInput = Schema.Struct({
  ...ReaderModelInput.fields,
  workspaceRoot: Schema.NonEmptyString.check(Schema.isMaxLength(4096)),
});
export type ReaderAtlasInput = typeof ReaderAtlasInput.Type;
export const ReaderPublishInput = Schema.Struct({
  ...ReaderAtlasInput.fields,
  item: ReaderMemory,
});
export type ReaderPublishInput = typeof ReaderPublishInput.Type;
export const ReaderAtlasSourceInput = Schema.Struct({
  ...ReaderAtlasInput.fields,
  head: ReaderMemory.fields.head,
  path: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
});
export type ReaderAtlasSourceInput = typeof ReaderAtlasSourceInput.Type;
