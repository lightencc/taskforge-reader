import { vite as gtCompiler } from "@generaltranslation/compiler";
import type { Plugin } from "vite-plus";

const name = /\bTaskForge Reader\b/g;
const webCopy =
  /\/(?:apps\/web|packages\/(?:client-runtime|shared))\/src\/.*\.(?:ts|tsx|json)(?:\?|$)/;

export function readerBranding(command: "build" | "serve"): Plugin[] {
  const compilers: Plugin[] = [gtCompiler()].flat();
  // GT must record the original catalog IDs before replacing English display text.
  // In dev, only compile sources containing a product name.
  for (const compiler of compilers) {
    const transform = compiler.transform;
    if (command === "serve" && transform && typeof transform === "object") {
      compiler.transform = {
        ...transform,
        filter: { id: { include: webCopy, exclude: /\.test\./ }, code: /\bTaskForge Reader\b/ },
      };
    }
  }
  return [
    ...compilers,
    {
      name: "reader:brand-copy",
      transform: {
        order: "pre",
        filter: { id: { include: webCopy, exclude: /\.test\./ }, code: /\bTaskForge Reader\b/ },
        handler(code) {
          return code.replace(name, "TaskForge Reader");
        },
      },
    },
  ];
}
