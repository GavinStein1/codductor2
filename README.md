![Codductor 2](docs/banner.webp)

# Loadout

A desktop app over [Claude Code](https://code.claude.com). You save a model, skills, MCP servers and spending limits as a named **class**, then **deploy** that class into a git worktree, where a Claude Code session does the work. Each deploy is a workspace with its own branch, chat, terminal and diff.

The screens borrow the create-a-class menus of a first-person shooter:

| In Loadout | What it is |
| --- | --- |
| Primary weapon | The lead model and its effort |
| Attachments | Up to 10 skills Claude may load by itself |
| Secondary weapons | The subagent models for workers and reviewers |
| Melee | The fallback model |
| Operator | A plugin that sets how the session works, and the permission mode |
| Tactical, lethal | One MCP server each |
| Ammo | Hard limits: dollars, turns and minutes |
| Game mode | The git repository to work in |
| Briefing | The first prompt |

Loadout is an early personal project. It is developed and tested on macOS with Apple silicon only.

> [!WARNING]
> A deploy starts a real Claude Code session. It is billed to your Anthropic account, and it can edit files and run commands in its worktree under the class's permission mode. Set ammo limits on your classes.

## Requirements

| Need | Version | Check |
| --- | --- | --- |
| macOS, Apple silicon | Other platforms are untested | |
| Git | Any recent version | `git --version` |
| Node.js | 24 or later. `.nvmrc` pins 24 | `node --version` |
| pnpm | 12.23.0, pinned by `packageManager` in `package.json` | `pnpm --version` |
| Claude Code credentials | See below | |
| An operator plugin | See below | `claude plugin list` |

**pnpm.** Node 24 ships Corepack, which installs the pinned pnpm:

```bash
corepack enable
```

Without Corepack, install the same version yourself:

```bash
npm install --global pnpm@12.23.0
```

**Claude Code credentials.** Loadout starts Claude Code through the [Claude Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk), which brings its own Claude Code binary and reads the same settings, skills, plugins and MCP servers as the `claude` command. Either sign in once with the `claude` command, or set `ANTHROPIC_API_KEY` in the environment that starts Loadout.

**An operator plugin.** Every class needs an operator, and each operator is a Claude Code plugin. The built-in classes use Poteto mode, which is the `pstack` plugin:

```bash
claude plugin marketplace add cursor/plugins
```

```bash
claude plugin install pstack@cursor-plugins
```

The other operator, Matt Pocock, is the `mattpocock-skills` plugin:

```bash
claude plugin install mattpocock-skills@claude-plugins-official
```

If Claude Code reports that it does not know that marketplace, add it first with `claude plugin marketplace add anthropics/claude-plugins-official`.

## Install and run

```bash
git clone https://github.com/GavinStein1/codductor2.git
```

```bash
cd codductor2
```

```bash
pnpm install --frozen-lockfile
```

```bash
pnpm build
```

```bash
pnpm start
```

`--frozen-lockfile` installs the exact versions in `pnpm-lock.yaml`, so every install gets the same dependencies. The first install and the first start download the Claude Code binary and Electron, about 500 MB in total.

After you pull new commits, run the install and build commands again before `pnpm start`. `apps/desktop/start.sh` runs all three in one step.

## Check the install

```bash
pnpm typecheck
```

```bash
pnpm test
```

Both finish without errors on a clean clone. The tests open no Claude Code session and cost nothing.

## Use it

The app is driven by the keyboard. The arrow keys move, Return chooses, and Escape goes back. The bar at the bottom of each screen lists the other keys.

1. **GAME MODE** picks the git repository.
2. **BRIEFING** takes the first prompt.
3. **CREATE A CLASS** makes and edits your own classes.
4. **DEPLOY** picks a class, yours or a built-in one, and starts the session in a new worktree, on a new branch.

Archiving a workspace removes its worktree. Its branch stays in your repository.

## Where Loadout keeps its files

Everything is under one state folder, `~/.loadout` by default: your classes and builds, the workspace database, the cached catalog of models and skills, and the worktrees in `~/.loadout/worktrees/`.

To use another folder, set `LOADOUT_ROOT`, or pass `--root`:

```bash
pnpm start --root=/tmp/loadout-scratch
```

A scratch folder lets you try the app without touching your real Loadout state.

## Command line

`pnpm build` also builds a small command over the same engine:

```bash
node packages/cli/dist/main.js list
```

```
loadout run <class> "<briefing>" [--deny-spawns]
loadout deploy <class> "<briefing>" [--id <id>] [--branch <branch>]
loadout send <id> "<text>"
loadout list
loadout archive <id> [--force]
  --root <dir>   where Loadout keeps its state. Default $LOADOUT_ROOT, then ~/.loadout
```

Run `deploy` and `run` from inside the git repository to work in. `list` and `archive` cost nothing. The others send a message to Claude Code.

## Package an app

```bash
pnpm build
```

```bash
pnpm package
```

This writes an unsigned `Loadout.app` to `apps/desktop/release/mac-arm64/`. It is a local build, not a signed or notarised release.

## Repository layout

```
packages/
  core/      Schemas, the class compiler, built-in classes, the IPC contract. No Node or Electron imports.
  engine/    Effect services over Node: catalog, worktrees, sessions, store, combat record.
  cli/       The `loadout` command.
apps/
  desktop/
    src/main/      Electron main process. Builds the Effect runtime and serves IPC.
    src/preload/   The bridge between main and the page.
    src/renderer/  React screens, one reducer per screen.
    scripts/       Checks that drive the built app, and the scripts that made the art.
docs/
  PLAN.md             Product decisions and the results of the first experiments.
  IMPLEMENTATION.md   The technical plan and a record of each change.
```

Two rules hold across the code: nothing outside `apps/desktop/src/renderer` imports React, and nothing in `packages/core` imports Node or Electron.

## Develop

| Command | What it does |
| --- | --- |
| `pnpm build` | Builds every package and the desktop app into `dist/` folders |
| `pnpm start` | Starts the built desktop app |
| `pnpm typecheck` | Type-checks every package |
| `pnpm test` | Runs every unit test with Vitest |
| `pnpm package` | Packages the built app as an unsigned `Loadout.app` |

The scripts in `apps/desktop/scripts/` drive the built app with Playwright and check what it shows. The comment at the top of each script gives its command, and says if it opens a real session and so costs money. This one costs nothing and uses its own scratch state:

```bash
cd apps/desktop && node scripts/menus-ui.mjs --out /tmp/loadout-menus
```

It prints `PASS` and leaves screenshots of each screen in the `--out` folder.

## Art, sound and licence

The source code is released under the [MIT licence](LICENSE).

The licence does not cover the pictures in `apps/desktop/src/renderer/art/` or the sound in `apps/desktop/src/renderer/sounds/`. Some of those files are placeholders from a private prototype that Loadout holds no licence to share.

Loadout is not affiliated with or endorsed by Anthropic, Activision, or the authors of the plugins it loads. Claude and Claude Code are trademarks of Anthropic. Call of Duty and Modern Warfare are trademarks of Activision.
