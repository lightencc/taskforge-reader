# TaskForge Reader

TaskForge Reader (short: Reader) is a **code understanding and review tool**. It is a TaskForge spin-off built on a fork of T3 Code: the T3 Code server, clients, and agent integrations are the technical base, and Reader adds the reading and review layer on top. This file was inherited from upstream T3 Code; the engineering rules below still apply, but the product is TaskForge Reader, not T3 Code.

## Product purpose

Coding agents produce code faster than people can read it line by line. Reader helps people:

- **Understand** the core design and architecture of large repositories from the top down (intent, structure, flows), drilling into code only when needed.
- **Communicate with AI more effectively**, by grounding questions and answers in exact code locations and in a model of the repository that people have reviewed.
- **Keep AI-generated code maintainable under human supervision**, by reviewing changes against the architecture instead of reading every diff line by line.

Reader is not a full IDE (it does not edit code), not a general code search platform, and not a replacement for T3 Code's existing coding, terminal, and diff features. Design baseline: [docs/reader/design-v0.3.md](docs/reader/design-v0.3.md); later confirmed changes: [docs/reader/m3-spec-revision.md](docs/reader/m3-spec-revision.md).

### Core features

- **Clickable code references** (`path:start-end`) that open and highlight the cited range in place, with anchor status (`exact`, `moved`, `changed`, `lost`) so a citation never silently points at the wrong lines.
- **Select and ask**: select code and ask a follow-up in the original context.
- **DeepWiki-style Wiki generation** for a repository, with visible generation progress; local generation works without sending code to a model, and Codex enrichment only runs when explicitly chosen.
- **Architecture maps** and the repository model (intent, modules and dependencies, flows).
- **PR architecture projection and review reports** in the left-column **Git** tab: affected modules, new dependencies, touched invariants, and file risk.
- **Guided tours** and saved reading paths.
- **Notes on selections**, private by default and shared only explicitly.

### Layout

Three columns, and attention stays in the center:

- **Left**: navigation with tabs (repository reading: tours, review queue, notes, history; **Git**: pull requests, branches, commits), maximizable.
- **Center**: main content. Wiki pages, architecture maps, and PR review reports appear as content cards embedded in the conversation and expand in place into a full reading view; follow-up questions float over the text.
- **Right**: auxiliary multi-tab `reader` panel for code references, related pages, PR diffs, and notes; collapsible, keeps the maximize button.

### Branding

The UI is called **TaskForge Reader** and follows the TaskForge style. User-facing UI (window title, sidebar, menus, about page) must not present the product as T3 Code or describe it as an "unofficial T3 fork". "Built on T3 Code" may appear in documentation and license files only. Do not reintroduce upstream T3 Code names, wordmarks, or logos into the UI.

## Milestones and scope

Per the design doc: **M0** reference jump and select-and-ask; **M1** structure skeleton and value validation; **M2** PR architecture projection; **M3** tours and reading experience; **M4** gates and code jump (LSP).

- **Do not start M4 work without Stephen's explicit go-ahead.**
- Product and scope decisions belong to Stephen. Do not expand scope beyond the requested task.

## Keeping the fork close to upstream

Reader must stay easy to sync with upstream T3 Code releases.

- Put new Reader code in Reader-owned locations: `apps/server/src/reader/`, `apps/server/src/mcp/toolkits/reader/`, `apps/web/src/reader/`, `packages/reader-core/`, `packages/reader-analyzer/`, `packages/reader-mcp/`, `packages/reader-relocation/`, `packages/contracts/src/reader*.ts`, `scripts/reader/`, `docs/reader/`.
- Touch upstream files only through thin seams. Prefer a new Reader file plus a one-line mount over editing upstream logic. Keep upstream diffs minimal.
- Seam budget, measured by `scripts/reader/seam-check.ts` as changed lines in files that upstream already had (Reader-owned and newly added files, and the one-time branding change S10, are excluded): **M0 ≤ 260 lines, M3 cumulative ≤ 340 lines**. Before pushing changes that touch upstream files, run:

  ```sh
  node scripts/reader/seam-check.ts --stage m3
  ```

  If a change would exceed the budget, find a smaller seam or raise it with Stephen instead of quietly spending the budget.
- The Reader core packages (`reader-core`, `reader-analyzer`, `reader-mcp`) must not depend on `@t3tools/*`.

## Data, credentials, and safety boundaries

- **Official T3 credentials may be reused read-only.** Reader may read login state from the official T3 data directory (`~/.t3/userdata`) and copy it into Reader's own profile; never write to, modify, refresh, or delete anything in the official T3 directory, and never start Reader against it. `READER_OFFICIAL_T3_USERDATA_DIR` overrides the source directory (see `apps/server/src/reader/officialCredentials.ts`).
- Never print, commit, or log credentials, tokens, or secrets.
- Code stays on the machine that runs the Reader server: static analysis runs locally, and Reader must not add new upload destinations. Wiki enrichment by a model (Codex) runs only when explicitly chosen.
- Pilot and evaluation repositories (for example taskforge-mvp) are read-only inputs to Reader: do not modify them from Reader work.
- All pushes and pull requests go to `lightencc/taskforge-reader` with base `main`. Never push to or open pull requests against upstream `pingdotgg/t3code`.

## Terminology

- **you** = the agent reading this file. **Stephen** = the owner of TaskForge Reader and the decision maker for product and scope. **user** = a person using Reader. **agent** = coding agent running inside Reader.
- Upstream T3 Code terms still describe the inherited base: domain terms (environment, project, thread, turn, provider, checkpoint, etc.) are in [00_glossary.md](docs/internals/00_glossary.md).
- Reader terms: **CodeRef** (a code citation with a pinned version and anchor status), **model / Wiki** (the layered repository understanding stored in the target repository's `.reader/`), **projection** (a PR's changes mapped onto the architecture), **seam** (a small Reader change inside an upstream file), **tour / reading path**.

## Inherited engineering rules

The rest of this document comes from upstream T3 Code and still governs how to work in the shared codebase (process safety, checks, tests, Effect conventions, docs). Where it says "T3 Code", read it as the inherited base of TaskForge Reader. Reader-specific rules above take precedence.

## The three ways to hurt yourself

1. **Killing by pattern.** Never `pkill -f`, `pgrep | kill`, or `kill` a PID you found by matching a name, path, or worktree string. Your own agent process has this worktree's path in its argv, and this machine runs several other dev servers at once. Kill only a PID you captured at spawn, or the owner of your port from `ss -H -ltnp` after confirming `/proc/<pid>/cwd` is your worktree.
2. **Writing to the live install.** `~/.t3/userdata` is the developer's real T3 Code database, in use while you work. Reading or copying from it is fine. Never start a server against it, never open it read-write, never clean it up.
3. **Baking in origins.** Never set `VITE_HTTP_URL` or `VITE_WS_URL` for dev. Dev is single-origin and Vite proxies `/api`, `/ws`, `/oauth`, and `/.well-known`. Setting them bakes localhost into the bundle and silently breaks every remote browser.

## Hit every surface

The most common defect in this repo is a change that works on the path you tested and is missing everywhere else. Before calling frontend work done, walk this list and say which entries applied:

- **Entry points.** Chat view, Settings, command palette, and keybindings. Fixing one is not fixing the feature.
- **Clients.** Web, desktop (Electron shell/IPC), and both mobile clients (`apps/mobile` React Native and `apps/mobile-nitro` Nitro UI). Shared logic lives in `packages/client-runtime`.
- **Providers.** Every provider adapter needs a decision, even if the decision is "not supported here".
- **Agents.** Capabilities a user triggers should be service methods reachable by MCP tools and scheduled tasks, not inline handler code.
- **Contracts.** Wire changes go in `packages/contracts` so server, web, mobile, and desktop follow.
- **Reverse states.** Every way in needs a way out and a way to see it (snooze/unsnooze, close/reopen). A one-way door is a bug.
- **Connection modes.** Local, remote/relay, and tunnel; multi-device and multi-environment.
- **Languages.** Translate user-facing copy in `apps/{web,mobile}/src/i18n/translations` (`vp run i18n:generate` / `vp run i18n:check`) and `apps/marketing/src/i18n`. See [14_i18n.md](docs/internals/14_i18n.md).
- **Docs.** Check whether the change makes existing guidance inaccurate. Follow [Documentation](#documentation).

## Dev servers and test data

See [00_development.md](docs/operations/00_development.md) for setup, ports, seeding (`vp run migrate-dev-db`), and [reusable dev auth](docs/operations/00_development.md#reusable-dev-credential). Agent-specific rules:

- **Worktree setup:** Wait while `.t3/setup-running` names a live PID; do not run `vp i` concurrently. If no `.t3/setup-*` marker exists, run `vp i` yourself.
- **Process lifecycle:** Start dev servers, Metro, and builds from your own shell so they exit with your session—never detach with `systemd-run`, `nohup`, `setsid`, or `tmux` unless asked. Stop background tasks with your harness's own stop (`vp` does not forward SIGTERM to child Vite/server processes).
- **Sharing (`vp run dev --share`):** Wait for `pairingUrl:` and hand the full URL to the user. Never wire `tailscale serve` by hand, open the URL yourself, or consume the user's one-time pairing link. Mint another with `node apps/server/src/bin.ts pair` if needed.
- **Test data:** Always copy in (never symlink) and refresh `statev2.sqlite`, not `state.sqlite`. Bring `secrets` / `settings.json` only if the flow under test needs them.
- **Extra checkouts:** Put `git worktree add` next to this worktree, not in `/tmp`, and remove it when done.

## Verifying

- Before you push, run `vp run check:changed`. **Do not run repo-wide checks** (`vp run -r test`) unless asked—CI owns the full suite.
- For Reader changes, also run the Reader tests you touched (`vp test run apps/server/src/reader apps/web/src/reader packages/reader-core packages/reader-analyzer packages/reader-mcp packages/reader-relocation scripts/reader`) and `node scripts/reader/seam-check.ts --stage m3` when upstream files changed. Say plainly which checks were run and which were not.
- Iterate with `vp test run <files>` (add `-t "<name>"` for large files) and `vp run check <paths>` (format, lint, type errors and the Effect rules in one pass; without paths it checks the whole workspace in about a minute). Plain `vp lint` and `vp check` fail with an unknown `effecttsgo` plugin: only this script loads the Effect build of Oxlint. Run `node -e` snippets from the owning package (`effect` does not resolve from repo root).
- Proof of a fix is not automatically a permanent test: commit a new test only when it clears the keep bar in [15_testing.md](docs/internals/15_testing.md) (zero new tests is valid, and almost never add a new standalone test file for a single bug fix). Follow [15_testing.md](docs/internals/15_testing.md) for draining async work (no sleeps/polling), web browser tests (`await using screen = await render(...)`), and real-app [Scenarios](docs/internals/15_testing.md#scenarios) (`vp run scenarios:prove`).
- Give user-visible frontend changes one integrated pass in a real client: `test-t3-app` for web, `test-t3-mobile` for mobile (primary agent only; subagents do not launch dev servers). Inspect the rendered result and walk the flow as a user using the feature—checking layout, visual hierarchy, and ergonomics—and fix anything rough until you are satisfied before handing back. Use the free `Replay (dev)` provider unless the change depends on a real provider (then pick its cheapest model, e.g. Haiku or Luna). On mobile, run `vp run mobile:install <ios|android> [device-id]` before Metro rather than rebuilding from scratch.

## Evals

`evals/` checks how real models behave with T3 Code's model-facing text: agent instructions, MCP tool descriptions and schemas, and generated titles. Before changing that text, read [evals/README.md](evals/README.md) and run the evals it names. When fixing a model behavior bug, add a case that fails before the fix.

## Pull requests

- Never make a PR unless the developer explicitly asks you to do so.
- Reader PRs target `lightencc/taskforge-reader`, base `main`, never upstream `pingdotgg/t3code`. Keep a PR as draft when asked.
- `origin` is not always GitHub. Check `git remote get-url origin` before your first forge command and use that forge's CLI and skill. See [Forge mirror](docs/operations/00_development.md#forge-mirror-optional).
- Conventional commit titles, plain language: `fix(web): new threads no longer spike CPU`.
- Body: the problem in a sentence or two, then how you fixed it. In Verification, list your proof (including ephemeral repro output or captures); `Tests kept: none` is normal when a fix does not clear the keep bar. End with the model and harness that did the work.
- UI changes need before/after images; motion or timing needs a short video. Upload PR evidence to GitHub—never commit PR-only screenshots or assets.
- One request is one PR. Split only when asked. Outside contributions follow [CONTRIBUTING.md](CONTRIBUTING.md#one-problem).
- When babysitting: call `watch_pull_request` and end your turn. Do not poll or sleep. Verify each bot finding against the source, fix real ones, dismiss false positives with a written reason. Stay quiet when nothing is new; stop when bots are green on the latest commit.

## Documentation

Most code changes do not need an internal documentation change. Agents can read the code.

- `docs/internals/` is for architectural decisions and their reasons, constraints that span components, and implementation traps that are hard to discover from the source. Before adding a paragraph, ask what a maintainer would get wrong without it. If reading the relevant code answers the question, leave it out.
- Do not document every feature, enumerate fields, methods, constants, timeouts, or migration numbers, narrate control flow, maintain file catalogs, or append PR summaries. Anything that can drift will drift; types, tests, and code already record the implementation. The glossary defines shared vocabulary; it is not a feature index.
- A local reason the code can't show goes in a short nearby code comment. Use an internal doc when the reasoning crosses boundaries or needs context the code cannot carry well. Link to the relevant source instead of copying it.
- When a documented decision or constraint changes, rewrite or remove the affected text. Do not append another account of the new behavior. A new internal page needs a distinct, durable reason to exist.
- `docs/user/` helps users accomplish tasks in the shipped product's voice, without implementation details or contributor tooling. Focus on what a feature does, how to start, and anything unintuitive—not descriptions of buttons, layouts, or UI tweaks.
- `docs/operations/` holds maintainer setup, release, and debugging runbooks. Keep end-user server instructions in `docs/user/`.

## Plans and work artifacts

- Do not commit implementation plans, research notes, or agent scratch files (keep temporary material outside the worktree).
- Track active maintainer work in its GitHub issue or project item; external proposals belong in Ideas discussions. A merged PR is the implementation record.

## Where code lives

- `apps/server` - WebSocket, event-sourced orchestration (`Orchestrator` → `EventSink` → `EffectWorker`), providers, checkpointing. Read [02_effect-services.md](docs/internals/02_effect-services.md) and `.repos/effect/LLMS.md`.
- `apps/web` - React/Vite UI. `apps/desktop` wraps it; `apps/mobile` is React Native; `apps/mobile-nitro` is the Nitro UI mobile client; `apps/marketing` is the site.
- `packages/contracts` - Effect/Schema wire contracts plus small derived helpers. No heavy runtime logic.
- `packages/shared` - shared runtime utils, subpath exports, no barrel.
- `packages/client-runtime` - client connection and domain state shared by web and mobile.
- Reader code: `apps/server/src/reader/` (Reader services, SQLite `reader.sqlite`, jobs, atlas, projections, notes, paths, official-credential read-only reuse), `apps/server/src/mcp/toolkits/reader/` (`reader_*` MCP tools), `apps/web/src/reader/` (three-column reading UI, cards, code refs, Git tab, notes, tours), `packages/reader-core`, `packages/reader-analyzer` (CLI `reader`: `init`, `analyze`, `check`, `validate`, `map`, `wiki-check`, `migrate`, `confirm`, `review`), `packages/reader-mcp`, `packages/reader-relocation`, `packages/contracts/src/reader*.ts`, `scripts/reader/` (seam check, M1/M2 evaluations), `docs/reader/` (design and evidence).
- `.repos/` - vendored read-only references. Never edit or import from them (`vpr sync:repos` updates them; if sparse-checked-out, read via `git show origin/main:.repos/<path>`).

### Internal docs by area

Read the matching doc before changing code in that area; code review enforces them.

| Area                                       | Read first                                                                                                                                                                                        |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Architecture & orchestration               | [00_glossary.md](docs/internals/00_glossary.md), [01_architecture.md](docs/internals/01_architecture.md)                                                                                          |
| Server Effect services & errors            | [02_effect-services.md](docs/internals/02_effect-services.md)                                                                                                                                     |
| Providers & ACP                            | [03_providers.md](docs/internals/03_providers.md)                                                                                                                                                 |
| Auth, MCP, guest links, assets, security   | [04_environment-auth.md](docs/internals/04_environment-auth.md), [SECURITY.md](SECURITY.md)                                                                                                       |
| Remote routes, peer links, previews        | [05_remote.md](docs/internals/05_remote.md)                                                                                                                                                       |
| T3 Connect & relay                         | [06_t3-connect.md](docs/internals/06_t3-connect.md)                                                                                                                                               |
| Server updates & crash recovery            | [07_server-updates.md](docs/internals/07_server-updates.md)                                                                                                                                       |
| Telemetry & analytics                      | [08_product-analytics.md](docs/internals/08_product-analytics.md)                                                                                                                                 |
| Client connection & sync runtime           | [09_connection-runtime.md](docs/internals/09_connection-runtime.md)                                                                                                                               |
| Web UI primitives, styles & React Compiler | [10_web-ui.md](docs/internals/10_web-ui.md)                                                                                                                                                       |
| Mobile layout, navigation & dev lifecycle  | [11_mobile-layout.md](docs/internals/11_mobile-layout.md), [12_mobile-navigation.md](docs/internals/12_mobile-navigation.md), [13_mobile-development.md](docs/internals/13_mobile-development.md) |
| Translations & UI copy                     | [14_i18n.md](docs/internals/14_i18n.md)                                                                                                                                                           |
| Writing & reviewing tests                  | [15_testing.md](docs/internals/15_testing.md)                                                                                                                                                     |
| Wire budgets, server metrics & perf        | [16_performance-regressions.md](docs/internals/16_performance-regressions.md)                                                                                                                     |
| Repo & package scripts                     | [17_scripts.md](docs/internals/17_scripts.md)                                                                                                                                                     |

## Taste

- Complexity belongs at the adapter boundary. Orchestration stays pure, UI stays dumb.
- Client mutations use `createEnvironmentRpcCommand`, declare protected methods in `CLIENT_GUARDED_RPC_SCOPES`, and gate UI with `permissionAtom` (server stays authoritative). Keep raw RPC clients inside `rpc/`.
- Server features are Effect services using `Effect.fn("Service.operation")` with thin transport handlers; see [02_effect-services.md](docs/internals/02_effect-services.md).
- `apps/web/src/components/ui` exports own their look (`shadcn/no-restyle` enforces this); see [10_web-ui.md](docs/internals/10_web-ui.md).
- Inferred types over annotations. `any` is the enemy.
- Default to no comment. Write one only for a constraint, external quirk, or invariant the code can't show (1–4 lines max; `t3code/no-low-value-comments` enforces this).
- React effects are only for synchronizing with external systems. Derive in render and act in handlers; any remaining effect states its reason via `// oxlint-disable-next-line t3code/no-unreasoned-state-sync -- <why>`.
- No continuously repainting animations; they peg the GPU on high-refresh displays.
- Security matters, but do not over-index on dev-mode or maintainer-only features. Read [SECURITY.md](SECURITY.md) before auditing or triaging reports.
- If a rule here fights the task in front of you, say so loudly and get a human sign-off before breaking it.
