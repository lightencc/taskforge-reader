<p align="center">
  <a href="https://github.com/lightencc/taskforge-reader">
    <img src="./assets/prod/t3-black-web-icon-192x192.png" width="80" height="80" alt="TaskForge Reader logo" />
  </a>
</p>

<h1 align="center">TaskForge Reader</h1>

TaskForge Reader helps you understand a repository, follow a code reference to its source, and review AI-generated changes against the design. Start with the repository map, open a Wiki page, or select code to ask a question or save a private note.

## Install on macOS

Open the TaskForge Reader disk image, drag **TaskForge Reader** into **Applications**, then open it from there. Reader uses its own desktop profile and can run alongside the original app.

To build a local disk image on Apple silicon, install the Node.js and pnpm versions listed in [package.json](./package.json) and run these commands from the repository root.

```sh
pnpm install --frozen-lockfile
PATH="$PWD/node_modules/.bin:$PATH" T3CODE_DESKTOP_SIGNED=false \
  node scripts/build-desktop-artifact.ts --platform mac --target dmg --arch arm64
```

This creates a local build without Apple notarization. The desktop profile lives in `~/Library/Application Support/taskforge-reader`. Reader stores its server data in `~/.taskforge-reader` by default.

## Documentation

- [Reader design and workflows](./docs/reader/design-v0.3.md)
- [Development setup](./docs/operations/00_development.md#first-checkout)
- [Architecture](./docs/internals/01_architecture.md)
- [Report a problem with Reader](https://github.com/lightencc/taskforge-reader/issues)

## License and attribution

TaskForge Reader is an independent, unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code). It is not affiliated with or endorsed by T3 Tools, Inc. The source is available under the [MIT License](./LICENSE). The upstream [trademark policy](./TRADEMARK.md) applies to the original project's name and artwork.
