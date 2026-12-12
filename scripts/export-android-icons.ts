#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import sharp from "sharp";

const ADAPTIVE_CANVAS = 432;
const OUTPUT_DIRECTORY = "apps/mobile/assets";

export class AndroidIconRenderError extends Schema.TaggedError<AndroidIconRenderError>()(
  "AndroidIconRenderError",
  { layer: Schema.String, cause: Schema.Defect() },
) {}

const rasterize = (layer: string, body: string) =>
  Effect.tryPromise({
    try: () =>
      sharp(
        Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="${ADAPTIVE_CANVAS}" height="${ADAPTIVE_CANVAS}" viewBox="-20 -20 168 168">${body}</svg>`,
        ),
      )
        .png()
        .toBuffer(),
    catch: (cause) => new AndroidIconRenderError({ layer, cause }),
  });

const exportAndroidIcons = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repositoryRoot = path.resolve(import.meta.dirname, "..");
  const map = yield* fs.readFileString(
    path.join(repositoryRoot, "assets/prod/app-icon.icon/Assets/map.svg"),
  );
  // Android tints the alpha channel. The route and X need transparent cutouts.
  const mask = `<mask id="map"><style>path {fill:white} path[stroke] {stroke:white} path[fill="none"] {fill:none;stroke:black}</style>${map}</mask>`;
  const rect = '<rect x="-20" y="-20" width="168" height="168"';
  const outputs = [
    ["android-icon-foreground.png", yield* rasterize("foreground", map)],
    [
      "android-icon-mark.png",
      yield* rasterize("mark", `${mask}${rect} fill="white" mask="url(#map)"/>`),
    ],
    [
      "android-icon-background-dev.png",
      yield* rasterize("dev-background", `${rect} fill="#17283e"/>`),
    ],
    [
      "android-icon-background-nightly.png",
      yield* rasterize("nightly-background", `${rect} fill="#252038"/>`),
    ],
  ] as const;
  for (const [name, contents] of outputs) {
    yield* fs.writeFile(path.join(repositoryRoot, OUTPUT_DIRECTORY, name), contents);
    yield* Console.log(`wrote ${OUTPUT_DIRECTORY}/${name}`);
  }
});

if (import.meta.main) {
  exportAndroidIcons.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
