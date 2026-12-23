# Loadout: technical implementation plan

Product decisions and spike results are in [PLAN.md](PLAN.md). Designs are in [Paper](https://app.paper.design/file/01M8N9QBMW9AZ6S19V2413YFN9): `6 · Loadouts v3`, `7 · Gunsmith v3`, `8 · Workspace v3`.

A claim marked **verified** was run in the spike. A claim marked **assumed** was not.

## What gets built

A desktop app that deploys a class into a git worktree and runs a Claude Code session there.

| Slot | Holds | SDK mechanism | Status |
| --- | --- | --- | --- |
| Operator | Poteto mode or Matt Pocock, required, plus permission mode | Poteto mode: `/pstack:poteto-mode` opens the first message. Matt Pocock: no command, and his model-invoked skills join `skills`. Either way `settings.enabledPlugins` turns the other operator's plugin off. `permissionMode`. | Poteto verified, run C3. Exclusivity verified in PR31 |
| Primary | Model, effort, 0 to 10 skills Claude can fire | `model`, `effort`, `skills` | Verified, runs B, C1, G |
| Secondary 1 | Worker model, effort, count | pstack role lines appended to the system prompt | Verified, run I2 |
| Secondary 2 | Reviewer model, effort, count | The same | Verified, run I2 |
| Melee | Fallback model | `fallbackModel` | Assumed. In the types, not run. |
| Tactical, lethal | One MCP server each | `settings.allowedMcpServers` lists the class's servers | Verified in PR1. An empty list loads none. |
| Ammo | Dollars, turns, minutes | `maxBudgetUsd`, `maxTurns`, an app timer that calls `interrupt()` | Dollars and turns verified, runs E1, E2. Timer assumed. PR8, run live: the dollar limit counts per process and the turn limit per message. |

Not in this version: perks, streaks, field upgrades, wildcards, game mode, a separate objective.

## Stack

- Electron for the shell.
- Effect v4 and TypeScript for everything outside the view.
- React for the screens, with one reducer per screen.
- `@anthropic-ai/claude-agent-sdk`, pinned. The spike used 0.3.332.
- pnpm workspaces, Vite, Vitest.
- node-pty for the workspace terminal's shell, pinned at 1.2.0-beta.19 because 1.1.0 ships its darwin `spawn-helper` without the execute bit, and xterm.js to draw it (PR33).

Rule: nothing outside `apps/desktop/src/renderer` imports React. Nothing in `packages/core` imports Node or Electron.

## Repo layout

```
loadout/
  packages/
    core/        Schemas, compile(), built-in classes, IPC contract. Pure.
    engine/      Effect services: Catalog, Worktrees, Sessions, Store, Record. Node.
    cli/         `loadout` command over engine.
  apps/
    desktop/
      src/main/      Electron main. Builds the Effect runtime, serves IPC.
      src/preload/   contextBridge. Exposes three functions.
      src/renderer/  React screens.
```

## Core: types and compile

Every type is an Effect `Schema`, so the same definition parses class files, validates IPC, and types the code.

```ts
type Loadout = {
  id: LoadoutId
  name: string
  source: 'builtin' | 'user'
  operator: { pack: 'poteto-mode' | 'matt-pocock'; permissions: PermissionMode }
  primary: { model: ModelAlias; effort: Effort; attachments: SkillName[] }  // 0 to 10
  secondary1: Secondary | null
  secondary2: Secondary | null
  melee: ModelAlias | null
  tactical: McpServerName | null
  lethal: McpServerName | null
  ammo: { dollars: number | null; turns: number | null; minutes: number | null }
}
type Secondary = { model: ModelAlias; effort: Effort; count: number }
type Build = { id: BuildId; name: string; attachments: SkillName[] }  // PR18a: 0 to 10, no model
type Deployment = { loadout: Loadout; repo: RepoPath; baseBranch: BranchName; branch: BranchName; briefing: string }
```

`compile(deployment, operatorSkills)` is pure and trusts its input. `operatorSkills` are the class's operator's skills from the catalog. The catalog is checked earlier, by `parseLoadout(input, catalog)`. It returns:

```ts
type Compiled = {
  options: Options           // passed to the SDK's query()
  firstMessage: string       // "/pstack:poteto-mode " + briefing
  timeLimitMs: number | null // the engine enforces this
}
```

Parse rules, rejected at load:

- More than 10 attachments.
- An attachment that the catalog marks as not mountable. A skill any operator owns, such as `pstack:tdd` or `mattpocock-skills:tdd`, is not mountable.
- A skill, model, or MCP server the catalog does not list.
- A melee fallback that is the primary weapon's model. The SDK throws on it at launch (PR13).

A build is a saved set of mounts that any class can equip, whatever its model (PR18a). `parseBuild(input, catalog)` applies the name and mount rules above, with the class errors, and `describeLoadoutError(error, 'build')` words them for a build.

### How the secondaries reach pstack

pstack spawns its own subagents and picks each model from role lines in `~/.claude/rules/pstack-models.md`. `compile()` appends replacement lines to the system prompt for the session:

| Slot | pstack roles it sets |
| --- | --- |
| Secondary 1 | `swarm workers`, `arena runners` |
| Secondary 2 | `interrogate reviewers`, `arena cross-judge pool` |

Run I1 spawned a swarm worker on Opus medium from the global file. Run I2 added an override line and the same prompt spawned it on Haiku low. That is one run each, on Sonnet.

The count has no enforcement. It becomes one instruction line, such as "run at most 4 swarm workers at once".

## Engine: five services

Each is an Effect service with a live layer and a test layer.

**Catalog.** Lists models, skills, and MCP servers. It reads them from a session: `supportedModels()`, the init message, and `getContextUsage()`. A skill is mountable when the model's listing includes it and no operator owns it. Each skill records the operator whose plugin owns it, so one catalog serves every class and a screen keeps the skills the class's operator reaches. The spike found 100 skills, 34 in the model's listing, and 58 owned by pstack. The catalog is cached on disk and refreshed on each deploy.

**Worktrees.** Creates and removes git worktrees under `~/.loadout/worktrees/<repo>/<branch>`. Create reads `git worktree list --porcelain` first, so a repeat call is a no-op. Remove refuses a dirty worktree unless the caller confirms.

PR32: `snapshot(worktree, ref)` saves the worktree as one commit and points `ref` at it, so gc keeps it. The commit's tree is every file but ignored ones, written through a copy of the index so the real one is untouched. Its first parent is HEAD, and its second is a commit of the index. `restore(worktree, snapshot)` resets the checked-out branch to that HEAD, writes the files, deletes untracked files made since (`clean -fd`, so ignored ones like `node_modules` stay), and reads the index back. Running it twice changes nothing more. A commit made after the snapshot is reachable only through refs once restored. Refs are `refs/loadout/checkpoints/<workspace>/<prompt uuid>`, one per message, and `refs/loadout/undo/<workspace>`, which each rollback overwrites.

**Sessions.** Owns one SDK `query()` per running workspace, in streaming input mode so follow-up messages go to the same process. It maps SDK messages to chat rows, bridges permission requests, runs the time limit, and resumes by session id after a restart.

```
creating -> idle <-> running -> needs-you -> running
                       |-> stopped (success | max-turns | max-budget | time | interrupted | error)
stopped -> running   (a send continues the workspace)
idle | stopped -> idle   (rewound: a rollback or its undo, PR32)
any -> archived
```

A stop ends the process. A send on a stopped workspace opens a new one that resumes the session, and the new process gets the class's dollar and time limits afresh. A stopped workspace never wakes itself.

A permission request arrives in `canUseTool`. The service emits a row, waits on a `Deferred`, and resolves it when the renderer answers.

Subagent activity arrives as `task_started`, `task_summary`, and `task_notification` events, not as assistant messages. Verified, run F.

PR32: a send shows its row, snapshots the worktree, and then sends the prompt with a `uuid` of its own, which Claude Code keeps as the prompt's uuid in the transcript. The user row is `user:<uuid>`. A rollback restores the snapshot and drops the row and every row after it, and the next process resumes with `resumeSessionAt` at the transcript entry before that prompt, so the dropped turns fall off the transcript's branch. A fork copies the transcript up to that entry with `forkSession` into a new workspace on its own branch and worktree.

**Store.** SQLite, one file at `~/.loadout/loadout.db`.

```sql
workspaces(id, repo, branch, worktree, loadout_json, session_id, state, created_at, resume_at)
deploys(id, workspace_id, class_id, cost_usd, turns, stop_reason, pr_url, merged, ended_at, unpriced_stops)
skill_fires(deploy_id, skill, source, tokens)   -- source: 'tool' or 'file-read'
deploy_mounts(skill, deploy_id)                 -- PR7: the skills the deploy's class mounted
chat_rows(workspace_id, seq, row_id, row_json)  -- each workspace's chat, in arrival order
checkpoints(workspace_id, row_id, prompt_uuid, snapshot)       -- PR32: one per message sent with a snapshot
undos(workspace_id, snapshot, resume_at, rows_json)            -- PR32: the one rollback per workspace that can be undone
```

PR32: `resume_at` is the transcript entry the next process resumes at after a rollback, cleared at that process's first result. A rollback and an undo each write the chat, `resume_at`, the undo record, and the state in one transaction.

PR9: `unpriced_stops` counts the deploy's stops that cut a request before its response started. The SDK prices such a request at nothing, so while the count is above zero `cost_usd` is a lower bound.

Classes are JSON files in `~/.loadout/classes/`. Built-in classes ship in `core` and are read-only. PR18a: builds are JSON files in `~/.loadout/builds/`, one per build, written the same way. There are no built-in builds. The SDK keeps the transcripts, so the store holds no messages.

**Record.** Fills `deploys` and `skill_fires`.

- Cost and turns come from the result messages. PR8: a deploy's cost is the sum of each result's spend since the process's last result, and its turns the sum of each turn's round trips, over every process the workspace ran. `total_cost_usd` alone cannot give it: a resumed process starts that running total from the one its transcript saved, which a clean exit saves and a killed process does not.
- The meters move during a turn, before its result. While a workspace is busy, Sessions sends `ammo-updated` each second. Turns count each main-thread `message_start`, a lower bound that the result's `num_turns` replaces. Cost is the SDK's running total, read with the experimental usage call, less the total the process had already settled. A resumed process reads the total it carried in when it opens (`sdk-probe.mjs --scenario live-usage`: mid-turn reads answered in under 40 ms, rose after each response, and ended at the result's `total_cost_usd`). Only the results reach the store.
- A fired attachment is a `Skill` tool call. Verified, run C1.
- A pstack skill is counted when Claude reads `…/skills/<name>/SKILL.md`. This is a heuristic.
- Merged comes from `gh pr view --json state`, read when the screen opens. PR7: by the stored `pr_url`, else by the workspace's branch in its repo. A merged or closed answer is kept in `deploys.merged`. A missing gh, no pull request, or a failed call leaves that deploy unknown.
- A fire rate is deploys that fired the skill through the Skill tool at least once, of deploys whose class mounted it. A rate over no deploys is `'no-data'`.

## IPC contract

The renderer has no Node access. The preload script exposes `invoke(command)`, `subscribe(workspaceId, onEvent)`, and `openTerminal(workspaceId, size, onEvent)`. Both sides share one Schema file in `core`.

Commands, renderer to main:

```
catalog.get
classes.list | classes.save | classes.duplicate | classes.create | classes.delete
builds.list | builds.create | builds.save | builds.delete
workspaces.list | workspaces.deploy | workspaces.archive | workspaces.changes | workspaces.fork
session.send | session.interrupt | session.answerPermission | session.rollback | session.undoRollback
record.forClass | record.forSkill
```

Each command has a reply schema in `Replies`, and a failure crosses as `CommandError`: invalid, refused with a broken rule's sentence (PR20), or failed with the engine error's tag. `workspaces.deploy` takes the workspace id the renderer picked, the class, the repo, and the briefing. Main branches from the repo's current branch.

Builds (PR18a):

- `builds.list` answers every build with its `problem`, the rule it breaks against the catalog or null, as `classes.list` does.
- `builds.create { attachments }` saves a build of those mounts under the first free id and name, `build-1` and `Build 1`, and answers it.
- `builds.save { build }` writes the build under its id, so it also renames. Main parses it against the catalog and refuses a name another build uses, ignoring case and surrounding spaces. A refusal fails as `BuildRejected` with the rule, and nothing is written. `builds.create` goes through the same check.
- `builds.delete { id }` removes the build. A second delete changes nothing.

Equipping a build has no command. The screen copies the build's attachments into the class's primary weapon and saves the class through `classes.save`, whose parse judges them. The class keeps no link to the build, so a later edit or delete of the build leaves the class as it is.

Events, main to renderer, one stream per workspace:

```
state-changed | row-appended | row-updated | permission-asked | ammo-updated | stopped | chat-reset | undo-changed
```

A chat row is a tagged union: `user`, `assistant-text`, `tool`, `secondary`, `permission`, `stopped`. PR32: a `user` row carries `checkpoint`, true when a snapshot was saved before it was sent. Rows stored before PR32 decode with it false. `chat-reset` replaces every row, after a rollback or an undo. `undo-changed` says whether a rollback can be undone, and a new subscriber gets `{ undoable: true }` after its replay when one can. A text row streams in: appended empty, grown by `row-updated`, then marked done. A new subscriber first gets the workspace's state and every row this process has shown.

Terminal (PR33), one view of the workspace's shell per `openTerminal`, which answers `{ send(input), close() }`:

```
renderer to main  TerminalInput  write | resize
main to renderer  TerminalEvent  data | exited | failed
```

Main keeps one login shell per workspace, in the worktree it reads from the store, so the renderer never sends a path. A view of a running shell gets its output so far first, up to a million characters. `close` detaches the view and leaves the shell running. `exited` and `failed` end the view, and the next `openTerminal` starts a fresh shell. An unknown, archived, or creating workspace, or a spawn that throws, answers `failed`. `workspaces.archive` kills the shell once the archive succeeded, and quitting kills every shell. Keys and output skip the Effect runtime.

## Renderer

Four routes: the main menu, Create a Class, the gunsmith, and the workspace. Each screen has a model, a message union, and an `update` function, driven by `useReducer`. The reducers are plain functions and are tested without React. Every screen is drawn in Modern Warfare 2's menu style from `renderer/menu/`: the main menu and Create a Class (PR29), then the gunsmith, slot pickers, workspace, and countdown (PR30).

- **Main menu.** GAME MODE (the repo, from history or a new directory), BRIEFING, CREATE A CLASS, and DEPLOY, which picks a class, custom classes before the defaults, and starts the pre-match countdown. Its model lives in App, so the repo and briefing survive a trip into Create a Class.
- **Create a Class.** Custom classes only, then each class's slots in the game's order, with the class summary beside them, the class options popup, and slot pickers titled after their slot, the primary weapon's with its builds under the models (PR18b, PR30). It does not deploy.
- **Gunsmith.** Mountable skills, each with the description from its skill file, the rail, per-skill record, and B to save the mounts as a build (PR18b). Mounting saves, as picking does on the loadouts screen (PR14): there is no draft, and each mount or unmount sends the class to `classes.save` at once, shown until main answers (PR19).
- **Workspace.** Sidebar, chat, and the right-hand panel's two tabs: EQUIPPED, the class with live ammo, and TERMINAL, a shell in the worktree, which widens the panel to `min(560px, 42vw)` (PR33). PR32: a message with a checkpoint shows FORK and ROLLBACK on hover, and "Rolled back · UNDO" sits under the messages while a rollback can be undone.

Colours, type, and spacing come from the Paper file as CSS variables. Markdown is react-markdown with remark-gfm, and code highlighting is rehype-highlight.

### Class imagery

The pictures are view code, so they live in `renderer/art/` and `packages/core` holds none. PLAN.md has the product decisions. One pure function turns a class into what to draw, and the screens draw it without making picture choices of their own.

```ts
type PartKind = 'optic' | 'muzzle' | 'underbarrel' | 'laser' | 'magazine' | 'stock' | 'barrel' | 'grip' | 'ammo' | 'perk'
type GunFamily = 'opus' | 'sonnet' | 'haiku' | 'fable'
type EquipmentId = 'flash' | 'smoke' | 'stim' | 'sensor' | 'frag' | 'c4' | 'claymore' | 'drone'
type Part = { skill: SkillName; kind: PartKind }
type Weapon = { family: GunFamily | null; parts: Part[] }  // null: no known family, the unmarked rifle
type Kit = {
	operator: OperatorPack
	primary: Weapon
	secondary1: Weapon | null
	secondary2: Weapon | null
	melee: ModelAlias | null
	tactical: EquipmentId | null
	lethal: EquipmentId | null
}

kitOf(loadout: Loadout): Kit
assignParts(attachments: SkillName[]): Part[]   // one distinct part per mount, in mount order
gunFamily(alias: ModelAlias): GunFamily | null  // a substring match: claude-opus-5-5 is opus
equipmentFor(server: McpServerName, slot: 'tactical' | 'lethal'): EquipmentId
```

`assignParts` runs in two passes. First each skill whose own part is free claims it. Then the rest fall back. With one pass, a skill falling back could take a part that a later skill names as its own.

`art/Art.tsx` draws. A gun is a body drawing plus an anchor for each part kind, typed `Record<PartKind, Anchor>`, so the compiler refuses a gun that leaves one out. A part is drawn around its own origin and moved to the gun's anchor, with an optional scale for the small Haiku gun. Four guns and ten parts make fourteen drawings. `<Weapon size="hero" | "tile" | "thumb">` draws a gun, `preview` draws one part dashed, `hot` draws one part bright, and `callouts` names each mount. A `thumb` draws no parts, because they blur at sidebar width. `<Equipment>` and `<Knife>` draw the rest.

### Rendered art

The guns, the equipment, the knife, and the parts are images in `renderer/art/renders/`, made offline and committed. The app never calls an image service, and a build needs no key. 23 renders in all:

| Set | Images | Shown at | Shipped at |
|---|---|---|---|
| Equipment | `frag c4 claymore drone flash smoke stim sensor` | 200 by 200 hero, tile height | 400 by 400 |
| Knife | `knife` | 520 px wide hero, tile width | 1040 wide, its own height |
| Part icons | one per `PartKind` | a square, 28 px at the 1440 px window, at most 40 px | 96 by 96 |
| Add-ons on the gun | `optic muzzle underbarrel laser ammo perk`, from the same renders as their icons | at the part's real size on the gun | 400 on the long side, not turned |
| Guns | `opus sonnet haiku fable` | gunsmith hero up to 860 px wide, tile, equipped thumb | 1600 wide, its own height |

What each image shows is the user's call. On 2026-12-02 the user chose each of the 19 from proposals, and named a real firearm for each gun. The prompts use these subjects. A gun is always rendered bare, since its add-ons are separate renders placed on it.

| Image | Subject |
|---|---|
| `frag` | round fragmentation grenade with a spoon and pull ring |
| `c4` | block of plastic explosive beside a handheld remote trigger with an antenna |
| `claymore` | curved directional mine on folding legs |
| `drone` | small quadcopter, seen from above at an angle |
| `flash` | cylindrical stun grenade with rows of vent holes along its body, spoon and ring |
| `smoke` | cylindrical smoke canister with a coloured band marking it as smoke |
| `stim` | auto-injector pen |
| `sensor` | handheld motion sensor with a small screen |
| `knife` | clip-point combat knife pointing right, plain flat blade with room for a name, handle at left |
| `optic` | compact red dot sight on a rail mount, side-on, so its tinted lens shows edge-on and the dot itself does not |
| `muzzle` | suppressor, matte black cylinder with machined vents |
| `underbarrel` | vertical foregrip with a rail clamp |
| `laser` | compact laser module with a rail clamp |
| `magazine` | extended curved rifle magazine |
| `stock` | adjustable buttstock |
| `barrel` | bare rifle barrel with a gas block |
| `grip` | ergonomic rear pistol grip with finger grooves and a palm swell |
| `ammo` | three rifle cartridges side by side |
| `perk` | small metal weapon charm on a short chain |
| `fable` | CheyTac M200 Intervention bolt-action sniper rifle, bare: retractable stock, carry handle over the receiver, long fluted barrel, no scope, bipod, or muzzle brake |
| `sonnet` | AK-47, bare: wooden furniture, curved magazine, gas tube over the barrel, no muzzle device |
| `haiku` | HK UMP45, bare: boxy polymer body, straight magazine, folding stock, top rail, no muzzle device |
| `opus` | ACR-pattern rifle, bare: squared upper receiver, full-length top rail, adjustable stock, no muzzle device. The file now named `gun-opus.webp` shows a modernised AK-47 with tan furniture instead |

The operator is not part of that shoot. On 2026-12-02 the user asked for Poteto standing and holding a gun, like a Call of Duty operator select screen, in her own anime style, in her black top under a plate carrier, from head to knees, holding the Opus gun, which is a modernised AK-47 with tan furniture. `scripts/render-operator.mjs` sends the pstack portrait and `gun-opus.webp` as references to the Gateway's `/v1/images/edits`. The Hobby team's free tier refuses every Gemini image model and Meta's Muse, so it uses Grok Imagine (`spacexai/grok-imagine-image`, $0.024), which kept her face and the gun's waffle magazine and tan furniture better than Flux Kontext Pro ($0.04, tried twice). It came back on a painted armory, which `finish-art.mjs`'s flood fill cannot clear, so `scripts/lift-subject.swift` lifts her with macOS Vision's foreground mask, and `scripts/finish-operator.mjs` clears the mask's hazy edge, trims, and ships 480 by 615. Spend: $0.104, the balance going from $3.635 to $3.531.

On 2026-12-03 the user supplied a photo of Matt Pocock for his operator's likeness. `render-operator.mjs matt-pocock` sends three references: a crop of that photo, Poteto's shipped portrait for the style, pose, and framing, and `gun-opus.webp`. Of two Grok Imagine renders, the first kept the gun's tan waffle magazine and stock and the second turned them black, so the first ships. `lift-subject.swift` and `finish-operator.mjs <lifted> pocock` cut it to 480 by 652. Spend: $0.052.

Every prompt shares one sentence of framing, lighting, and materials, so the set reads as one shoot: the whole object filling about two thirds of the frame's width, key light from the front left, neutral white rim light on top, matte black polymer and dark gunmetal with worn edges, no logos, text, or markings, floating on a flat light-grey backdrop with no floor, ground line, or shadow. Most subjects are strict side views, front to the right. An add-on is placed on a side-on gun, so its prompt asks for it exactly side-on, flat like a technical drawing, with its mount toward the gun: the optic's rail clamp at the bottom, the suppressor's mount end at the left, the foregrip's and laser's clamps at the top.

Each piece of that wording fixes a render that came back wrong:
- A plain "red dot sight" came back without a lens or a dot. A plain "side view" came back as a front view of the optic and a three-quarter view of the suppressor.
- A first suppressor was cropped, and a frag filled a fifth of the frame and went soft when scaled up.
- A cool rim light came back as blue edges, and the optic sat on a thin horizon line until the prompt said there was none.
- "Round fragmentation grenade" came back segmented, so the frag asks for a plain smooth sphere.
- In the $0 test of parts on a gun, the bakeoff rifle came with a muzzle device floating off its barrel, and separately rendered parts came out bronze and khaki on a blue-grey gun until the materials were named.

#### Making the images

Two scripts make them, and neither runs in the build.

1. `scripts/render-art.mjs --set kit --out art-raw` asks Recraft V4.1 (`recraft/recraft-v4.1`, 1024x1024, or 1536x768 for the knife and the guns) through AI Gateway for each image, and writes the raw WebP to `art-raw/`. It reads `AI_GATEWAY_API_KEY` from the environment or the ignored `.env.local`, prints the team's balance before and after each image, and retries a 429, since the free tier allows 5 requests a minute. `--only <name>` redoes one image. PR25 adds `--set kit`, its 23 jobs, and `art-raw` to `.gitignore`. Today the script holds only the bakeoff's jobs.
2. `scripts/finish-art.mjs art-raw` turns each raw render into the shipped file, with `sharp`, a new dev dependency. For each image it:
   1. **Samples the backdrop** as the median colour of the image's border pixels. Recraft does not return the colour a prompt asks for: four bakeoff renders asked for `#0d0e0c` and came back between `#000000` and `#15171d`, each flat to within a few levels.
   2. **Clears the backdrop** by flood fill from every border pixel, within a tolerance of that colour.
   3. **Clears enclosed backdrop.** A fill from the edge cannot reach backdrop that the object surrounds: on the bakeoff rifle it left the opening of the trigger guard opaque at every tolerance up to 32, and the subjects have more such openings (pull rings, claymore legs, drone arms, the charm's chain). So any region still within a tight tolerance of the backdrop that is larger than 200 px, at the raw render's size, is cleared too. Highlights on a dark object are small and not flat, so they stay.
   4. **Cleans the cut edge.** Kept pixels within 3 px of the cut are a blend of object and backdrop. Each gets alpha by how far it is from the backdrop, and the backdrop is taken out of its colour. One pixel was too few: the frag's lit lower edge blended over about three and showed as a light fringe on the dark tile.
   5. **Trims** to the object.
   6. **Turns a long part, for its icon only.** A part icon whose trimmed box is over 1.5 to 1 turns 45 degrees, long axis rising to the right, so it fills a square. A suppressor at 2.5 to 1 squeezed into a square without turning would be 11 px tall in the rail.
   7. **Fits without cropping** with `fit: 'contain'` and a transparent background, never `sharp`'s default `cover`, which kept only 41% of the bakeoff suppressor and 33% of the foregrip in a 400 by 400 square. Equipment goes to 400 by 400 and icons to 96 by 96. An add-on also goes, unturned, to 400 on its long side for the gun. The knife goes to 1040 wide and each gun to 1600 wide, at their own heights.
   8. **Writes** WebP with alpha to `renderer/art/renders/`: `<equipment id>.webp`, `knife.webp`, `icon-<kind>.webp`, `addon-<kind>.webp`, and `gun-<family>.webp`, and `sizes.json` with each file's width and height, merged with what is there so a run with `--only` keeps the rest. `Art.tsx` lays the guns and add-ons out from it. It also writes a contact sheet to `art-raw/sheet.png`, with every image on a loadouts tile's ground and on a filled rail slot's light grey, to look at before committing. PR26's `--check art` screenshots show each gun with its add-ons at their anchors.

Transparency is needed because the pictures sit on two grounds: the loadouts tiles are dark, but a filled rail slot is `--text-2`, a light grey. The backdrop is light grey because a dark gunmetal object stands out from it. On a near-black backdrop, the bakeoff rifle's dark stock and muzzle went with the backdrop at a tolerance of 16.

#### Drawing them

`art/Art.tsx` loads the images as Vite asset imports into a `Record<EquipmentId, string>`, a `Record<PartKind, string>` for icons, a `Record<AddOn, string>` for the parts on the gun, and a `Record<GunFamily, string>`. A missing key fails `tsc`. A missing file passes `tsc`, because `vite/client` declares every `*.webp` import, but fails `node build.mjs` with `UNRESOLVED_IMPORT`. `img-src 'self' data:` already allows bundled files and the small ones Vite inlines as data URLs.

- `<Equipment id>` becomes `<img className="art art-equipment">`, with the item's name as `alt`. The image is square, so the hero's fixed 200 by 200 box and the tile's `width: auto` draw it unstretched. Its SVG drawings and the `.art-ring`, `.art-wire`, and `.art-lamp` classes, which only equipment uses, go.
- `<Knife model>` stays an SVG with today's 500-unit width, so `.art-engraving`'s 15-unit font draws the name at today's size: about 19 px tall in the 520 px hero. The viewBox is `0 0 500 107`, from the 1040 by 222 render, holding an `<image>` 500 wide and the engraving at (272, 44), on the flat of the blade. A viewBox as wide as the 1040 px render would halve the name to 9 px.
- `<PartIcon kind>` is new: `<img className="art-part-icon">` with an empty `alt`, since the slot names the part beside it, a square as wide as the slot's content and at most 40 px. A rail slot shows it between the mount number and the part name, and a previewed slot shows it at 60% opacity. The rail grows from 78 px to 96 px to fit it, which the gun above gives up. At the 1440 px window each slot is 44 px wide with 28 px inside, so the icon is 28 px. A prototype with the bakeoff's suppressor, optic, foregrip, and rifle, turned and fitted as above, put all four in their slots at 28 px, and at 40 px at 1920.
- `<Weapon>` keeps its SVG, and becomes a render with parts placed on it. PR26 made this change.
  - **The gun.** Each gun's SVG frame is its render's own pixels: the render is an `<image>` at (0, 0), and the viewBox is the union of the render and all six add-on boxes, so the gun never shifts when a part mounts, plus a callout band above and below. `name` is `CheyTac M200`, `AK-47`, `UMP45`, or `ACR`. The trimmed render's width is the gun's length, so `cm`, its units per centimetre, is 1600 over the real length: 135 cm for the M200, 88 for the AK-47, 69 for the UMP45 with its stock out (the render's is), and 90 for the ACR. A part is its real size on every gun, and the long M200 dwarfs the UMP45.
  - **Add-ons.** `type AddOn = 'optic' | 'muzzle' | 'underbarrel' | 'laser' | 'ammo' | 'perk'`. One table, `addOnArt`, gives each its picture, real width, and mount as a fraction of the picture: the optic 8 cm with its mount at the rail clamp's bottom centre, the suppressor 18 cm with its mount where its thread ends, so the thread goes into the barrel, the foregrip 4 cm wide (11 cm tall), laser 9 cm, and charm 3 cm hanging from the top centre, and the cartridges 5 cm by their centre. Each gun's `addOns` holds the six anchors in render pixels, 24 in all. The cartridges sit over the magazine and the charm hangs from a sling point or the receiver, since neither has a fixed place on a real gun. The laser keeps its `.art-beam` line from its lens to the frame's right edge.
  - **Built-in parts.** `type BuiltIn = Exclude<PartKind, AddOn>`: magazine, stock, barrel, grip. Each `Gun` gets `regions: Record<BuiltIn, ReadonlyArray<Point>>`, a polygon around that part of its render, 16 in all. `scripts/trace-region.mjs` traces each from the render's own outline inside a rough clip polygon drawn by hand, whose edges make the cuts where the part meets the rest of the gun. A mounted built-in draws nothing. The polygons are always in the SVG, unstroked, so a style can show them all.
  - **States.** Hot draws an add-on's image, or a built-in's region, with an olive glow, a CSS `drop-shadow` on the element rather than an SVG filter id, since many SVGs share a page. Preview draws an add-on's image greyed at 45% opacity with the glow, and a built-in's region dashed. A `thumb` draws the render alone, in a frame of the render only. A model with no known family draws the M200 at `grayscale(1)` and 50% opacity. Callouts keep their rows, upper for optic, muzzle, barrel, laser, and ammo, and each line starts at the top or bottom centre of the part's image box or region's bounding box. Text, lines, and glows are sized in CSS by `--u`, the frame units that make one unit of the old 690 by 280 line-art frame when the frame is fitted into that box, so they look the same size on screen on a long gun or a tall one. The loadouts hero caps the gun at 25% of the window's height, since the UMP45 at full width pushed the rail and the record off a 1440 by 856 window.
  - **What goes.** The line-art `parts` and gun bodies, `teeth`, `vents`, and `reach` went, and so did `.art-b`, `.art-d`, `.art-p`, `.art-pd`, and the line-art hot, ghost, and unmarked rules.

#### Checking them

`scripts/live.mjs --check art` is new and deploys nothing, so it costs $0. Before launch it writes user classes, as `--check loadouts` writes its broken class:

- Four classes with melee set and tactical and lethal servers whose names `equipmentFor` maps to all eight items between them. The check opens each class's tiles and its melee, tactical, and lethal heroes.
- One class whose primary has nine mounts, which `assignParts` gives nine of the ten parts. The check opens it in the gunsmith and selects an unmounted skill in the list, which previews the tenth part on the gun and on the rail.
- From PR26, one class per family with ten mounts. The check opens each on a tile, in the hero with callouts, and in the gunsmith, where Tab reaches the rail and Left focuses the magazine mount, then the optic mount. It also saves each gun with its regions outlined, by a style tag it injects, to check the traces by eye. A nine-mount class whose free part is the grip previews it dashed, and a class on a model that names no family draws the greyed M200.

It passes when every `img.art-equipment` and `img.art-part-icon` on those screens has `naturalWidth > 0`, every SVG `<image>` (the knife, and from PR26 the guns and add-ons) loads, which it checks by loading each `href` into an `Image` and awaiting `decode()`, because an SVG `<image>` has no `naturalWidth`, and a screenshot is saved of each screen.

## PRs in landing order

```
PR1 core + cli -> PR2 engine -> PR3 shell + chat -> PR4 loadouts -> PR5 gunsmith
                                        |-> PR6 equipped panel
                      PR2 -> PR7 record (data), shown by PR4 and PR5
PR8 continue a stopped workspace -> PR9 cost of a killed turn
PR11 class groups -> PR12 edit every slot -> PR13 melee rule -> PR14 picking saves -> PR15 slot pickers -> PR16 class options menu
PR16 -> PR17 gunsmith list keeps mounted skills
PR13 -> PR18a builds (data), shown by PR18b
PR17 + PR18a -> PR18b builds (screens) -> PR19 gunsmith saves on mount -> PR20 fix: DEFAULT model and refusal wording
PR21 -> PR22 class imagery: art and loadouts -> PR23 gunsmith bench -> PR24 operator and workspace -> PR25 rendered equipment, knife, and part icons -> PR26 lifelike guns with placed parts
PR27 enlarge chat pictures, pre-match countdown, archive from the sidebar
PR26 -> PR28 model picker art and stats
PR8 -> PR32 checkpoints: rollback, undo, and fork
PR31 -> PR33 a terminal in the workspace panel
```

PR4, PR5, and PR6 change an interaction and wait for your review before merge. A PR is verified when its unit, live, and perf boxes are all checked.

### PR1. Core and CLI

- [x] Depends on: nothing.
- [x] Files: `packages/core/src/{schema,compile,builtins,ipc}.ts`, `packages/cli/src/main.ts`.
- [x] Change: the schemas, `compile()`, five built-in classes, and `loadout run <class> "<briefing>"`.
- [x] Unit: `compile()` output for each built-in class. Each parse rule rejects its bad input. Result: 17 tests pass, and all five classes parse against the live catalog.
- [x] Live: run Bug hunt in a scratch repo. Pass when the init message shows Opus, the model's skill listing holds exactly the four attachments, and a swarm spawn uses Haiku. Result: one run, $0.35. Init showed `claude-opus-5-5` with no MCP servers, the listing held exactly code-review, simplify, run, and security-review, and the swarm spawn passed `haiku` at `low`.
- [x] Perf: time to first token against plain `claude -p`. Measure the baseline first. Fail when the class adds more than 500 ms. Result: the class adds 385 ms at the median, 6 runs per side alternating (`claude -p` 1,715 ms, range 1,582 to 1,883; class 2,100 ms, range 1,907 to 2,537). About 125 ms is the CLI starting and waiting for the catalog, and about 225 ms is the API reading the larger first message that loads Poteto mode.
- [x] Settle open questions 1 and 2 here. Result: both settled, see below.

### PR2. Engine

- [x] Depends on: PR1.
- [x] Files: `packages/engine/src/{catalog,worktrees,sessions,store,record}.ts`, new CLI commands `deploy`, `send`, `list`, `archive`. Result: the state machine has its own file, `machine.ts`, because Store and Sessions both use it.
- [x] Change: the five services, with the CLI as their first caller.
- [x] Unit: every state transition. A second create with the same id is a no-op. Row mapping for each SDK message kind. Result: 117 engine tests pass, 71 of them every state against every event. Row mapping runs on a recorded Haiku turn with a subagent. `task_summary` carries no task id and describes the lead, so it maps to no row.
- [x] Live: deploy two workspaces on one repo, kill the process mid-turn, restart. Pass when both resume and `git worktree list` shows two entries. Set a 3 turn limit and a 1 minute limit, and confirm each stops the run with its own reason. Result: both workspaces stayed `running` while their orphaned Claude Code children lived, went `idle` once the children exited, and resumed by session id with the first briefing remembered. `git worktree list` showed two entries besides main. The 3 turn class stopped with `max-turns` and the 1 minute class stopped at 60.0 s with `time`, each in the store and the CLI output. Haiku, $0.23 measured for all PR2 runs.
- [x] Perf: worktree creation on your largest repo. Fail above 3 seconds. Result: 2.57 s median of 7 runs, range 2.55 to 2.61 s, on a clone of a 47,151-file repo. Serial checkout took 4.76 s. Four checkout workers fixed it, and more were slower.

### PR3. Shell and chat

- [x] Depends on: PR2.
- [x] Files: `apps/desktop/src/{main,preload}/*`, `renderer/{App,Sidebar,Chat,Composer,rows}.tsx`. Result: the reducer is `renderer/chatReducer.ts`, because `chat.ts` and `Chat.tsx` collide on a case-insensitive disk. Engine changes: the `woke` event, `Worktrees.currentBranch` and `diffStat`, streamed text rows, `subscribe` replaying the chat so far, and the Claude Code binary path for a packaged app.
- [x] Change: the window, IPC, sidebar, and chat from artboard 8. New workspaces use Bug hunt, hard-coded. Result: markdown is react-markdown 10.1.0 with remark-gfm 4.0.1, and code highlighting is rehype-highlight 7.0.2. They render through React elements with no raw HTML, and highlighting runs in the same pass, synchronously, so a streaming row needs no async step.
- [x] Unit: the chat reducer. Result: 8 reducer tests (append, update in place, tool finish time, permission asked and answered, stopped, another workspace's event ignored, reopen, failure). The engine gained 15 tests: 157 tests pass across the three packages, and `pnpm -r typecheck` is clean.
- [x] Live: send the streak briefing in a real repo. Pass when rows stream in order, a permission prompt blocks until answered, and the sidebar diff count matches `git diff --shortstat`. Build a packaged app and repeat once. See risk 1. Result: `apps/desktop/scripts/live.mjs` drives the app with Playwright. Dev app: 25 rows in stream order, the first prompt (a Bash `cat` outside the worktree) held 10 s with no new event and the sidebar at needs-you, $0.79. Packaged app: 33 rows in order, the first prompt held 10 s, 280 of 280 samples taken while edits were uncommitted matched git, and an edit after the turn read `+3 −0` against git's `1 file changed, 3 insertions(+)`, $0.61. Poteto mode commits its work, so after the turn both read `+0 −0`.
- [x] Perf: frame time while a long reply streams. Fail when a frame exceeds 32 ms. Result: pass, no frame over 32 ms. In the packaged app, three replies of 2,709, 2,656, and 2,434 words streamed in about 1,000 row updates each, with worst frames of 16.6, 9.9, and 17.7 ms on a 120 Hz display. Five replays of the first recording at its recorded pace (`scripts/perf.mjs replay`) gave 16.6 to 16.7 ms. The slowest tasks, 10.6 to 13.6 ms, are all script: react-markdown parsing the whole growing reply on each update. That cost grows with the reply's length.

### PR4. Loadouts screen (review gated)

- [x] Depends on: PR3.
- [x] Files: `renderer/loadouts/*`. Result: also `classes.list`, which now parses each class against the catalog in main and answers with the rule it breaks, and `App.tsx`, which routes to the screen. PR3's form and its hard-coded Bug hunt are gone.
- [x] Change: artboard 6. Command N opens it. Command Return deploys. Result: the chat opens at once with the briefing as its first row, and main's own row replaces it. Left out until their PRs: the gunsmith tag and `+` tab (PR5), the combat record (PR7), and the opening cost, which open question 4 wants as a range that nothing measures yet.
- [x] Unit: focus movement. Deploy is disabled when the class fails to parse. Result: focus is one value, and every key is a lookup in one table. 12 screen tests walk every region by Tab, the tabs and the tile grid by arrows, the text fields, and a keyboard-only deploy of Feature, and check that a class main marked as failing disables deploy with main's reason. 171 tests pass across the packages, and `pnpm -r typecheck` is clean.
- [x] Live: with the mouse unplugged, pick Feature, type a briefing, and deploy. Pass when the chat opens with the briefing sent and the session runs the Feature class's model. Result: `scripts/live.mjs --check loadouts` presses keys only. A class mounting an unknown skill showed "Skill no-such-skill is not in the catalog", and Command Return did nothing. Feature then opened the chat with the briefing as its first row, main sent `/pstack:poteto-mode Reply with the single word ok.`, and the init message reported `claude-opus-5-5`. One run, $0.10.
- [x] Perf: Command Return to chat view. Fail above 300 ms, not counting worktree creation. Result: pass, 13.9 ms median of 7 runs, range 8.1 to 17.0 ms (`scripts/perf-deploy.mjs`). The span runs from the keydown's timeStamp to the second animation frame after the chat's first row is in the DOM. React's commit takes 3 to 6 ms, and the rest is waiting for the next frame. `git worktree add` began 702 to 752 ms after the chat was shown in every run, so the span cannot contain it. Main's own first row arrives 754 to 821 ms after the key, about 700 ms of that being the catalog read that deploy runs before the worktree.

### PR5. Gunsmith (review gated)

- [x] Depends on: PR4.
- [x] Files: `renderer/gunsmith/*`, class save and duplicate. Result: also `classes.delete`, which refuses a built-in, and the catalog's skill descriptions, which `catalogFromSession` reads from the session's command list. `classes.save` parses the class against the catalog in main before the store writes it.
- [x] Change: artboard 7. Duplicate a built-in class, mount and unmount skills, change model and effort, save. Result: R, the `R GUNSMITH` tag, or the `+` tab (a copy) opens it from artboard 6. D duplicates, Return mounts on the next free mount, Backspace unmounts on the rail, the arrows step the model and effort, Command S saves. Left out: pros and cons, which have no source, and the per-skill record (PR7). The last refusal shows where the record will go.
- [x] Unit: the gunsmith reducer. An eleventh mount is refused. Result: 14 reducer tests: mount, unmount, the eleventh mount refused with its reason, a built-in refusing every edit, duplicate then edit, a new model keeping or lowering the effort, a model with no effort levels refused, and a keyboard-only pass. 191 tests pass across the packages, and `pnpm -r typecheck` is clean.
- [x] Live: duplicate Bug hunt, mount simplify on mount 05, deploy. Pass when the session lists five skills and the class file on disk matches. Result: Bug hunt already mounts simplify, so `scripts/live.mjs --check gunsmith` mounts dataviz on mount 05 and switches the lead to Haiku. The deployed process, asked over the SDK's control protocol, listed exactly code-review, security-review, simplify, run, and dataviz, the class file's five. Main refused to write a class mounting an unknown skill. $0.0024.
- [x] Perf: list open time with 100 skills. Fail above 100 ms. Result: pass, 21.9 ms median of 7 runs, range 16.2 to 23.9 ms (`scripts/perf-gunsmith.mjs`, a cached catalog of 100 mountable skills). The span runs from the R keydown's timeStamp to the second animation frame after all 100 rows are in the DOM. React commits the list 4.7 to 12.8 ms after the key, and the rest is waiting for frames.

### PR6. Equipped panel (review gated)

- [x] Depends on: PR3.
- [x] Files: `renderer/workspace/Equipped.tsx`. Result: the pure model is `workspace/equippedModel.ts`, because `equipped.ts` and `Equipped.tsx` collide on a case-insensitive disk. Engine changes: `Worktrees.changedFiles` and the `workspaces.changes` command, and `subscribe` replaying the latest `ammo-updated`.
- [x] Change: the right panel from artboard 8. Rail with fired mounts, secondaries, ammo used, changed files. Result: a mount is fired once the chat shows a `Skill` call naming it. Changed files are diffed against the commit the branch's reflog starts at, because the store keeps no base branch, and untracked files count by lines. CONTEXT is left out: no event carries the current context size. Ammo moves once per turn, when a result arrives.
- [x] Unit: ammo percentages from events. Result: under, at, and over the limit (clamped at 100), and no limit (no bar fill). Fired mounts from a stream, `git diff --numstat` parsing, and changed files on a real worktree with committed, uncommitted, and new files. 167 tests pass across the three packages, and `pnpm -r typecheck` is clean.
- [x] Live: run to a $0.50 limit. Pass when the cost bar reaches the limit and the chat shows the stop reason. Result: `apps/desktop/scripts/ammo.mjs` deploys a Sonnet user class with `dollars: 0.5`. One run stopped at $0.6083 with the cost bar at 100 percent, reading `$0.61 / $0.50`, and the chat read `Stopped · max-budget`. The changed-files list matched git since the merge base with main.
- [x] Perf: none beyond PR3's frame budget. Result: pass. Three replays of PR3's recording with the panel mounted gave worst frames of 10.4, 16.7, and 12.4 ms, none over 32 ms, on a 120 Hz display.

### PR7. Combat record

- [x] Depends on: PR2 for data, PR4 and PR5 for display.
- [x] Files: `packages/engine/src/record.ts`, the record blocks on both screens. Result: also `store.ts`, whose migration 1 (by `user_version`) adds `deploy_mounts`, backfilled from each deploy's class snapshot, and the indexes for both queries, and `renderer/{CombatRecord.tsx,recordView.ts}`. Nothing set `pr_url` before, so `record.forClass` finds the pull request by the workspace's branch with `gh pr view <branch>` and stores its URL.
- [x] Change: record deploys and skill fires, show them. Result: the loadouts hero ends in the class's deploys, merged, and average cost. The gunsmith shows the selected skill's fire rate over every class. No deploys reads NO DEPLOYS YET. An unknown merge count reads as a dash. Left out: merged when fired, size when fired, and idle cost, which have no source.
- [x] Unit: fire rate and merged rate from fixture rows. Result: rates from fixture count rows (no deploys, an unknown merge state, all unknown), and queries on an in-memory store (a skill fired three times in one deploy counts once, file reads and fires from a deploy that did not mount the skill count nothing, a merged or closed pull request is kept and an open or missing one is asked again, gh in a repo with no GitHub remote reads as unknown, a PR2 database opens and backfills). 206 tests pass across the packages, and `pnpm -r typecheck` is clean.
- [x] Live: deploy twice, fire one attachment once. Pass when its fire rate reads 50 percent. Result: `scripts/live.mjs --check record` deploys a Haiku class mounting dataviz twice. The store held one Skill tool fire of dataviz, in the first deploy. The loadouts screen read 2 deploys and the gunsmith read 50%. Two runs, $0.0060 and $0.0054.
- [x] Perf: record query with 1,000 deploys. Fail above 50 ms. Result: pass. `forClass` 0.07 ms and `forSkill` 0.21 ms at the median of 7 runs, ranges 0.06 to 0.24 and 0.19 to 0.34 ms (`packages/engine/scripts/perf-record.mjs`, one class with ten mounts, 10,000 mount rows and 16,047 fire rows). Every deploy has a cached merge state, so no gh call is timed. Both plans use their index. `forSkill` is bound by one skill_fires index probe per mounting deploy: the bare statement takes 0.19 ms of it.

### PR8. Continue a stopped workspace

- [x] Depends on: PR2, PR6, PR7.
- [x] Files: `packages/engine/src/{machine,sessions,record,store}.ts`, `packages/core/src/ipc.ts`, `renderer/{Composer.tsx,chatReducer.ts,Chat.tsx}`, `renderer/workspace/*`, `packages/cli/src/main.ts`.
- [x] Change: a stopped workspace, whatever stopped it, takes a send. The send opens a new process that resumes the session, with the class's limits afresh. Result: the store holds the workspace's lifetime cost and turns. The `ammo-updated` event carries the current allowance (this process's spend and running time, and the latest turn's round trips) and the lifetime totals. Chat rows and the latest ammo now belong to the workspace, not the process, so a continued workspace keeps its chat and a returning subscriber sees all of it. The composer says a send continues, with a fresh allowance after a limit. The equipped panel shows the total beside the meters. The CLI `send` continues a stopped workspace through the same engine call.
- [x] SDK facts, run live on Haiku with `packages/engine/scripts/sdk-probe.mjs`, one run each. `total_cost_usd` is the process's running total, and a resumed process starts it from the total of a process that exited cleanly (`resume-cost`: B's first total 0.01299 = A's last 0.00794 + B's spend 0.00505), but from zero after a SIGKILL (`kill`). Every result carries `model_usage_since_last_result`, which is not in the SDK's types: the spend since the process's last result, without any carried total. `maxBudgetUsd` counts per process: a resumed process with a running total already above its $0.004 limit still ran 3 round trips, as the first process did (`budget`). `maxTurns` counts per message, not per process: with a limit of 2, two messages of 2 round trips each in one process both succeeded, as did a third in a resumed process (`turn-limit`). So the turns meter shows the latest message's round trips against the limit.
- [x] Unit: the machine takes `sent` from `stopped` for every reason and never `woke`. Sessions: a workspace stopped for each of the six reasons continues in a resumed process with the class's dollar and turn limits; one stopped at its dollar limit continues in the same app with its rows kept, its allowance back at zero, and its cost the sum of both processes though the second reported a carried running total; a continue gets the time limit afresh; a restarted app replays the stop reason and stored totals; a stopped workspace whose briefing never landed points back at deploy. `resultSpend` on the four results of a captured two-process session sums to the final running total. Reducer: a continue keeps the rows, and the composer's hint for each reason. 227 tests pass across the packages, and `pnpm -r typecheck` is clean.
- [x] Live: deploy a Haiku class with a tiny limit, let it stop, send again. Pass when the session answers from the first turn and the stored cost is the sum. Result: `scripts/live.mjs --check continue` deploys a $0.0001 class with a codeword in the briefing. It stopped at `max-budget`, the composer read "Stopped at the dollar limit. Send to continue with a fresh allowance", and the question sent from the composer was answered with the codeword. The first turn's 3 rows stayed above the second's 3, each process's meter started at zero, and the store held $0.0026128, the sum of $0.00213153 and $0.00048127. One run, $0.0026, after a first run at $0.0031 whose driver waited out its timeout. `loadout send` on a workspace stopped by its time limit answered from the first turn, and the store added $0.0008 to $0.0035.
- [x] Perf: Return in the composer to main's user row painted, a send that continues a stopped workspace against one on an idle workspace whose process is open. Result: 25.5 ms against 18.3 ms at the median of 7 runs each, alternating (ranges 16.2 to 26.4 and 15.5 to 18.5 ms, `scripts/perf-continue.mjs`). The continue opens the process before main shows the row: reading the session's transcript and spawning Claude Code. The first reply row took 2,028 ms against 1,080 ms (ranges 1,766 to 2,243 and 1,037 to 1,171 ms), so a continue costs about 0.95 s before Claude answers, which I infer is the new Claude Code process starting before its first API call. $0.0107 for the 14 sends and 2 deploys.

### PR9. Cost of a killed turn

- [x] Depends on: PR8.
- [x] Files: `packages/engine/src/{record,sessions,store}.ts`, `packages/core/src/ipc.ts`, `renderer/workspace/*`, `packages/cli/src/main.ts`.
- [x] Change: a turn stopped by the time limit or by Stop records its cost. Result: the root cause was found live first. After `interrupt()` the SDK writes a result 0 to 280 ms later, before the process closes, and it carries `total_cost_usd`. A stop mid-reply, mid-tool, while asking, while a foreground subagent works, or at the time limit is priced, a cut response from what had streamed, and the store kept it on `main` too. Two things still read as no cost. The cost meter and the total rounded to the cent, so every stopped Haiku turn, $0.002 to $0.003, read `$0.00`. They now show two significant figures under a cent. A stop before the turn's response starts cuts a request that the SDK prices at nothing: its result has `total_cost_usd` 0, no usage since the last result, and `duration_api_ms` 0 (`sdk-probe.mjs --scenario interrupt-early`, at 150 and 700 ms after the turn's init, and the PR2 fixture `interrupted-result.json`). The stream gives no better number. Such a stop is counted in `deploys.unpriced_stops`, carried on `ammo-updated`, and the panel's total reads `Total ≥ $x` with a note saying why.
- [x] A turn lost to a crash or an app quit has a different cause, and is left. No result reaches the app at all. After `interrupt()` and an immediate `close()`, or a SIGKILL, no result arrived (`interrupt` I4 and `kill`). After the clean close, the next process's carried total held the cut request's $0.00147, so Claude Code saved a cost the app never saw. After the SIGKILL nothing was carried.
- [x] Unit: from `fixtures/interrupted-turns.jsonl`, five Haiku turns captured after `interrupt()`. Mid-reply, mid-tool, asking, and subagent stops each record the spend their result carries and are not unpriced. The stop before the response records nothing and is unpriced, and the same result with no stop asked for is not. Sessions replays the mid-reply and before-response captures through a real interrupt and stores each cost and count. Meters under a cent, and the lower-bound total. 234 tests pass across the packages, and `pnpm -r typecheck` is clean.
- [x] Live: interrupt a running Haiku turn in the real app. Pass when the deploy's stored cost is above zero and the ammo meter shows it. Result: `scripts/live.mjs --check killed`. Stop mid-reply stored $0.00226783 and the meter read `$0.0023`. Stop while asking stored $0.00227203, read `$0.0023`. The time limit stored $0.00272403, read `$0.0027`. Stop at the turn's init got a result 58 ms later with `total_cost_usd` 0, stored $0 with one unpriced stop, and the panel read `Total ≥ $0.00 · 2 turns`. One run, $0.0073. The same check on `main` stored the same three costs and read `$0.00` on every meter.
- [x] Perf: none.

### PR10. Rename and delete a class (review gated)

- [x] Depends on: PR5, PR7.
- [x] Files: `renderer/gunsmith/*`, `renderer/loadouts/loadoutsReducer.ts`, `main/handlers.ts`, `core/schema.ts`, `engine/store.ts`.
- [x] Change: N opens the class's name field, and Command S saves it under the same id, so deploys and the record keep finding the class. Main refuses an empty name and one another class uses (ignoring case), with the parse rule as the reason. Command Backspace arms a delete, a second press confirms, and Escape or any other key disarms. The loadouts screen then selects the tab the gunsmith was opened from, held in range. A deleted class's deploys stay in the record, and `classes.duplicate` never reuses an id with deploys, so a new copy cannot inherit them. Workspaces keep their own copy of the class. Left out: delete from the loadouts screen.
- [x] Unit: rename, the field's keys, a built-in refusing both, and arm, confirm, and disarm in the reducer. In main, through `dispatch`: built-ins refuse rename and delete, an empty or taken name is refused and nothing is written, a rename keeps the record's deploys, and a delete keeps its deploy row while the next copy takes a fresh id. In the engine, a workspace answers after its class is deleted. 234 tests pass, and `pnpm -r typecheck` is clean.
- [x] Live: `scripts/live.mjs --check manage`, keys only. Result: Bug hunt 2 on Haiku low, refused as Feature and as empty, saved as Night shift under `bug-hunt-2`, deployed once, renamed Late shift with the record still at 1 deploy, armed, kept by Escape, then deleted. Its file and tab were gone, its deploy row stayed, and the workspace answered a second message. $0.0095.
- [x] Perf: key to paint, against PR5's 100 ms gate. Result: pass. 7 runs each (`scripts/perf-manage.mjs`, 100 skills). Rename save 13.8 ms median, range 11.0 to 16.3, with React's commit 1.2 to 3.1 ms after the key. Delete confirm to the loadouts tabs 25.2 ms median, range 17.7 to 26.9, with the commit 4.5 to 11.8 ms after the key: the delete, the screen's mount, and `classes.list`. The rest is waiting for frames.

### PR11. Class groups (review gated)

- [x] Depends on: PR10.
- [x] Files: `renderer/loadouts/*`, `renderer/App.tsx`, `renderer/gunsmith/Gunsmith.tsx`, `main/handlers.ts`, `core/{builtins,ipc,schema}.ts`, `scripts/{live,perf-groups}.mjs`.
- [x] Change: a DEFAULT CLASSES and CUSTOM CLASSES row above the class tabs, each showing only its own classes. A class's group is its source, read from the class, never stored. The group shown is one value in the focus, and the class picked is kept per group, so switching back returns to it. The row is a focus region between the repo and the tabs, reached by Tab and the arrows, switched with Left and Right. C, or the custom group's `+`, makes a class from nothing (`classes.create`: Feature's primary on Opus high, nothing mounted, every other slot empty, named Custom 1 under the first free id). D, or the default group's `+`, duplicates the selected class. Both save through `classes.save`, so main parses them, and land picked in the custom group. An empty custom group says how to make one. The gunsmith's D still makes an unsaved copy, which lands in the custom group once saved. The `+` tab no longer opens the gunsmith on a copy, so the gunsmith's `duplicate` prop is gone.
- [x] Unit: the group row's keys, each group showing only its classes, the pick kept per group and held in range, D and C from every region but the text fields, a saved copy picked in the custom group, the gunsmith's return finding a class in whichever group holds it, and deploy from either group. In main, `classes.create` saves through the parse, lists as the user's with no problem, and never takes a deleted class's id. 260 tests pass, and `pnpm -r typecheck` is clean.
- [x] Live: `scripts/live.mjs --check groups`, keys only and one click pass, no deploy. Opens on the five built-ins. Shift+Tab reaches the group row, Right shows the empty custom group with its how-to. C saved Custom 1 (Opus high, no mounts) and showed it alone under custom. Left showed the built-ins only. D on Feature landed Feature 2 in custom. Each group kept its pick. A click switched groups and the custom `+` made Custom 2. Custom showed exactly the three files on disk and default exactly the built-ins, and deploy was ready in both. $0. The `manage` check, its keys moved past the group row, passed again on Haiku for $0.0095. The `loadouts`, `streak`, `gunsmith`, `record`, `continue`, and `killed` checks share the moved helpers and were not rerun.
- [x] Perf: key to paint for a group switch, against the screen's 100 ms gate. Result: pass. 7 runs each way with 12 custom classes (`scripts/perf-groups.mjs`): to custom 10.6 ms median, range 8.7 to 15.0; to default 10.4 ms median, range 7.1 to 15.2. React's commit lands 1.2 to 1.6 ms after the key, and the rest is waiting for the second frame. `perf-gunsmith.mjs` and `perf-manage.mjs`, moved to pick from the custom group, still pass (3 runs each: 23.2, 11.7, and 24.7 ms medians). `perf-deploy.mjs` was moved the same way and not rerun.

### PR12. Edit every slot (review gated)

- [x] Depends on: PR11.
- [x] Files: `renderer/loadouts/{loadoutsReducer,slotEditors}.ts`, `renderer/loadouts/{Loadouts,SlotEditor}.tsx`, `renderer/loadouts/loadouts.css`, `renderer/gunsmith/*`, `main/handlers.test.ts`, `scripts/{live,perf-editors}.mjs`.
- [x] Change: every slot of a custom class is edited on the loadouts screen. Return, or a click on the selected tile, opens its editor in the hero; on the primary weapon it opens the gunsmith, as R does. One editor per slot, each holding only its slot's value: a secondary is none or a model, one of that model's effort levels, and a count of one or more (the schema's only bound); melee is none or any catalog model; tactical and lethal are none or one catalog server each; ammo is three typed limits, empty meaning none; the operator is the permission mode, the pack fixed at Poteto mode. Up and Down pick a row, Left and Right step the value, Return commits, Escape cancels, and the tile and hero preview the value while the editor is open. A commit changes the class's draft, kept per class. Command S saves the selected class's draft through `classes.save`, whose parse is the only judge of a value: the renderer refuses only text that is not a number. Deploy sends the saved class. A tab with unsaved edits carries a dot, and the hero says so. Escape, R, and deploy arm while any draft exists, as the gunsmith's delete does: the same key again drops the drafts and goes, and any other command keeps them. A built-in refuses every editor with the read-only notice. The gunsmith: a click on a filled mount unmounts it, and the footer names the key that acts where the focus is, Backspace on the rail.
- [x] Unit: each editor's keys (a secondary's model list skipping models with no effort levels, its effort held to the model's levels, its count held at one, Left past the first model clearing it; melee offering a model with no levels; one server each for tactical and lethal; the permission mode; ammo typed, cleared, and refused when not a number), the draft and save flow (the draft shown, the saved class untouched until Command S, Command S committing an open editor, an edit back to the saved value leaving no draft, a refused save keeping the draft with main's reason, an edit made during a save kept), deploy sending the saved class, Escape, deploy, and R arming and confirming, the built-in refusal, and the gunsmith's footer. In main, each slot's edit saves, is written as sent, lists with no problem, and clears again; a model or server outside the catalog is refused with the parse rule, and a zero limit, a part turn, and a zero count are refused by the command's decode with the field named, the file keeping the last good class. 280 tests pass, and `pnpm -r typecheck` is clean.
- [x] Live: `scripts/live.mjs --check custom`, keys only but one click. C made Custom 1. Return on the primary opened the gunsmith, where a click on filled mount 01 unmounted it with the footer reading `⌫ UNMOUNT`, and Haiku low was saved. The editors set secondary 1 to Haiku low × 2, melee Sonnet, tactical codegraph (the catalog listed codegraph, supabase, and paper), ammo $0.5 and 3 turns, and the operator to accept edits; lethal's editor was opened and cancelled. The draft was marked and the file untouched until Command S, R armed and another key kept the edits. The file held exactly those values. The Haiku deploy's init message read `claude-haiku-5-5`, `acceptEdits`, and codegraph alone, connected. Its launch options read `--model=haiku`, `--fallback-model=sonnet`, `--max-turns=3`, `--max-budget-usd=0.5`, `--permission-mode=acceptEdits`, and its initialize request carried `swarm workers: haiku low` and `Run at most 2 swarm workers or arena runners at once.` Three runs, $0.0090, $0.0022, and $0.0022. `--check groups` passed again, $0.
- [x] Perf: key to paint for opening and committing an editor, against the screen's 100 ms gate. Result: pass. 7 runs each (`scripts/perf-editors.mjs`): secondary 1 open 10.8 ms median (range 6.7 to 15.0), commit 9.9 ms (6.4 to 12.8); melee open 10.8 ms (9.5 to 13.9), commit 10.7 ms (5.9 to 14.6). React's commit lands 0.5 to 1.9 ms after the key, and the rest is waiting for the second frame.

### PR13. Melee must differ from the primary

- [x] Depends on: PR12.
- [x] Files: `core/schema.ts`, `scripts/live.mjs`, tests.
- [x] Change: `parseLoadout` refuses a melee fallback equal to the primary weapon's model, with the reason "The melee fallback opus is the primary weapon's model. Pick another, or none". The SDK 0.3.332 throws "Fallback model cannot be the same as the main model" when it builds the launch arguments, so before this such a class saved and listed clean and failed only at deploy. Save, list, deploy, and the CLI all parse, so each now names the rule instead.
- [x] Unit: the rule refuses equal models and passes different ones either way round; `describeLoadoutError` names it; main refuses the save with the reason and writes nothing. 281 tests pass, and `pnpm -r typecheck` is clean.
- [x] Live: `scripts/live.mjs --check melee`, keys only, no deploy. Custom 1 on Opus with melee Opus: Command S showed main's reason, the file kept `melee: null`, and the edit stayed a draft. Melee Sonnet then saved. $0.
- [x] Perf: none. One comparison in the parse.

### PR14. Picking saves (review gated)

- [x] Depends on: PR13.
- [x] Files: `renderer/loadouts/{loadoutsReducer,slotEditors}.ts`, `renderer/loadouts/Loadouts.tsx`, `renderer/loadouts/loadouts.css`, tests, `scripts/{live,perf-editors}.mjs`.
- [x] Change: picking a slot value saves it, as Call of Duty's create-a-class does. Return in an editor, or its DONE button, sends the class with the value to `classes.save` and closes the editor; Return on the value already shown sends nothing. Escape closes it with nothing changed. The draft machinery is gone: `Model.drafts`, the armed exits and their notices, `saveRequest`, the unsaved dot and hero line, and the screen's Command S. Escape, R, and deploy go on one press. `Model.saving` holds each class as last sent, by id, and a tile and the hero show it over the saved class until main answers. `saved` replaces the class and drops the entry if it is still the one sent, so an edit sent while another is on its way stays shown. A refusal drops it the same way, so the tile falls back to the saved class, and shows main's reason. The renderer still refuses only text that is not a number, and a built-in still refuses every editor. Deploy sends the saved class. The gunsmith keeps its own draft and Command S.
- [x] Unit: Return sends the class with the new value and shows it before main answers, and `saved` makes it the saved class; Return on the shown value sends nothing; a refused save puts the saved class back with main's reason; an edit sent while another is on its way stays shown when the first is saved or refused; Escape sends nothing and leaves the screen as before the editor opened; Escape, deploy, and R go at once with a save on its way; deploy sends the saved class; a class on its way stays shown across group and class switches; Command S is no longer read; not a number sends nothing; the built-in refusal. 281 tests pass, and every package's typecheck is clean.
- [x] Live: `scripts/live.mjs --check custom`, keys only but one click. After each Return, with no Command S, the file on disk held the new value: secondary 1 Haiku low × 2, melee Sonnet, tactical codegraph, ammo $0.5 and 3 turns, the operator accept edits. Lethal's editor was opened, stepped to a server, and cancelled with Escape, and the file was byte for byte as before. The file then held exactly the class built. Command Return deployed it on one press: the init message read `claude-haiku-5-5`, `acceptEdits`, and codegraph alone, and the launch options read `--fallback-model=sonnet`, `--max-turns=3`, `--max-budget-usd=0.5`. $0.0090. A `--no-deploy` run stopping after the file check passed for $0. `--check melee`: melee Opus on an Opus primary was refused by main with its reason, the file kept `melee: null`, and the tile fell back to NONE; melee Sonnet then saved. $0.
- [x] Perf: key to paint for opening and committing an editor, and key to main's answer painted, against the screen's 100 ms gate. Result: pass. 7 runs each (`scripts/perf-editors.mjs`), every commit read back from the class file: secondary 1 open 12.0 ms median (range 7.1 to 13.0), commit 8.7 ms (7.3 to 13.9), saved 21.9 ms (15.9 to 30.6); melee open 8.8 ms (5.7 to 13.8), commit 8.8 ms (6.1 to 13.9), saved 23.1 ms (15.2 to 30.6). React's commit lands 0.5 to 1.9 ms after the key, and the value paints on the next frames without waiting for main. Saved adds the IPC round trip, main's parse, and the file write.

### PR15. Pick every slot from a list (review gated)

- [x] Depends on: PR14.
- [x] Files: `renderer/loadouts/{loadoutsReducer,slotEditors}.ts`, `renderer/loadouts/{Loadouts,SlotPicker,AmmoEditor}.tsx` (`SlotEditor.tsx` renamed and cut to ammo), `renderer/loadouts/loadouts.css`, `renderer/gunsmith/*`, tests, `scripts/{live,perf-editors}.mjs`.
- [x] Change: every slot but ammo is picked from a list, as Call of Duty's create-a-class does. Return on a tile, or a click on the selected tile, opens the slot's picker in the screen's body, as artboard 9 draws it. The primary opens the lead model picker, not the gunsmith, and R on the grid still opens the gunsmith. The picker shows the class name, the slot, and what it holds (`LEAD MODEL / PRIMARY`, `SECONDARY 1 / WORKER MODEL`, `SECONDARY 2 / REVIEWER MODEL`, `MELEE / FALLBACK MODEL`, `TACTICAL` and `LETHAL / MCP SERVER`, `OPERATOR / PERMISSIONS`). Its list holds every option with a note (`✓ EQUIPPED`, `LEAD MODEL`, `IN SECONDARY 2`, `MELEE FALLBACK`, `IN LETHAL`, `EMPTY`) and an `n / total` count. The focused option is named large with a `› SLOT · PREVIEW` chip, and an IF YOU EQUIP THIS strip shows each field before and after, `KEPT` where unchanged. For the primary and the secondaries, a TUNE panel gives effort, and for secondaries also count. Up and Down move the cursor. T enters the tune rows, where Up and Down pick a row, Left and Right step it, and T or Escape go back. Return equips from either and returns to the tile through PR14's save. Escape in the list leaves with nothing changed. On the lead picker, R equips and opens the gunsmith once main has written the class. A click moves the cursor, and a click on the focused row equips. The footer names only the keys that work where the focus is. The picker state is `{ slot, cursor, tuning, tune }`. One registry keyed by slot gives the options with their notes and effort levels, the tune rows, the tune the class holds, the compare fields, and each option's write into the class. It replaces `stepValue`, `moveRow`, and the per-slot `commitEditor` branches. The options are read from the catalog and the class, never stored. A move keeps the tuned effort through `resolveEffort`. The gunsmith loses its model and effort regions, edits, keys, and hints. It is only about mounts, and its rail head names the lead read-only. Main's parse stays the only judge: melee on the lead model is noted before equip and refused by main after.
- [x] Unit: each slot's options and notes (primary models with effort levels; secondaries and melee none then models, melee including one with no levels; servers noted when the other slot holds them; the permission modes), the cursor held at both ends, T toggling the tune rows and doing nothing on none or a slot that tunes nothing, the effort held to the focused model's levels and the count at one or more, the tuned effort kept across models, Return from the list and from the tune rows sending the right class, each slot writing only its field, Return on the held option sending nothing, Escape leaving the screen as before, R on the lead picker saving then opening the gunsmith and doing nothing on the others, the built-in refusal of every picker, the picker and tile footers, and the gunsmith with no model or effort region. PR14's save tests run through the pickers. 292 tests pass (core 25, engine 159, desktop 108), and every package's typecheck is clean.
- [x] Live: `scripts/live.mjs --check custom --no-deploy`, keys only but one click. C made Custom 1. Return on the primary opened LEAD MODEL with Opus marked equipped. Haiku was tuned to low, and R wrote `{"model":"haiku","effort":"low"}` to the file and opened the gunsmith on it, reading `HAIKU · EFFORT LOW`. There Tab twice returned to the list, and a click on filled mount 01 unmounted it. The secondary 1 picker noted Haiku as LEAD MODEL and equipped it at low × 2. The melee strip read `FALLBACK NONE SONNET` before Sonnet was equipped. Tactical took codegraph and the operator accept edits. Each pick reached the file after its Return. Lethal's picker was moved and left with Escape, and the file stayed byte for byte the same. The file then held exactly the class built. $0. `--check melee`: the picker noted Opus as LEAD MODEL, main refused it with its reason, the file kept `melee: null`, and the tile fell back to NONE. Sonnet then saved. $0. `--check gunsmith`, its lead now switched through the picker: R from the lead picker on Bug hunt 2 read `HAIKU · EFFORT HIGH` with the five mounts kept, and the Haiku deploy listed exactly those five skills. $0.0092. `--check manage` was moved the same way and not rerun.
- [x] Perf: key to paint for opening a picker, moving its cursor, and equipping, plus key to main's answer painted, against the screen's 100 ms gate. Result: pass. 7 runs each (`scripts/perf-editors.mjs`), every equip read back from the class file. Secondary 1: open 10.3 ms median (range 7.9 to 12.3), move 10.0 ms (7.0 to 12.1), equip 9.2 ms (7.8 to 12.6), saved 25.1 ms (16.0 to 29.0). Melee: open 9.0 ms (6.7 to 14.9), move 9.3 ms (7.6 to 11.7), equip 10.7 ms (7.6 to 13.0), saved 27.3 ms (18.5 to 28.2). React's commit lands 0.7 to 4.5 ms after the key, and the rest is waiting for the second frame. Saved adds the IPC round trip, main's parse, and the file write.

### PR16. Class options menu (review gated)

- [x] Depends on: PR15.
- [x] Files: `renderer/loadouts/{loadoutsReducer,slotEditors}.ts`, `renderer/loadouts/Loadouts.tsx`, `renderer/loadouts/loadouts.css`, `renderer/gunsmith/*`, `renderer/App.tsx`, tests, `scripts/{live,perf-manage}.mjs`.
- [x] Change: class admin lives in one menu that drops from the selected class tab, as Call of Duty's create-a-class does and as artboard 6b draws it. O on the class tabs or the tiles opens it, and so does a click on the selected tab. Up and Down move, Return chooses, Escape closes, and a click outside closes. While it is open it takes every key it reads, the grid and the deploy strip dim, and the footer reads its keys. `Model.menu` is one state machine: `null | { _tag: 'list'; cursor } | { _tag: 'renaming'; text } | { _tag: 'deleting' }`. The rows are derived from the selected class and never stored. A built-in gets `DUPLICATE TO EDIT`, with `RENAME` and `DELETE` dimmed as `CUSTOM ONLY` and skipped by the cursor, and the italic line "Built-in classes are read-only. Duplicate one to change it." A custom class gets `DUPLICATE`, `RENAME`, and `DELETE`. Duplicate names the custom tab the copy lands on (`→ CUSTOM 03`) and goes through D's path. Rename turns its row into a field, prefilled and selected. Return sends the trimmed name through PR14's `sent`, `saved`, and `save-refused`, so the tab shows the new name at once and falls back with main's reason. Escape goes back to the list. Delete arms on Return, and the menu reads "↵ again deletes NAME. It cannot be undone. Esc keeps it." A second Return sends `classes.delete`. The list then loads again, and the pick stays at the same index in the group, held in range. Escape goes back to the list. D and C stay as shortcuts. The grid's footer gains `O CLASS OPTIONS` on the tabs and the tiles. A tab that is not selected shows only its number, and on hover it shows `02 · FEATURE` in a light tag under it. The gunsmith loses D, N, its name field and `name` region, Command Backspace and its arming, the `duplicated` message, the `deletion` state, and their hints and tests. It always opens on a saved class, so `saved` is never null, and a built-in's notice says to press O on the loadouts screen. The selection the list loads is now a class id. App's gunsmith route no longer carries the group and tab it came from, because only a deleted class needed them. The board's DEFAULT FOR NEW WORKSPACES row is left out, because nothing stores a favourite class. The picker's and the gunsmith's focused list row now draw one border in the focus colour. Before, an outline sat 2px outside the row, and the list's scroll clipped its sides.
- [x] Unit: the menu's rows for a built-in and a custom class, the cursor opening on the first row and skipping dimmed rows, O from the tabs and the tiles and typing in the text fields, Escape closing with the focus kept, every key taken while open, no class to open it on, duplicate landing picked in custom, rename sending the trimmed name and showing it, a taken and an empty name refused with the tab falling back, Escape from the field back to the list, an unchanged name sending nothing, delete arming and naming the class, confirming with the class's id, Escape keeping it, the pick after a delete, the footer in each menu state and `O CLASS OPTIONS` only where O works, and the gunsmith reading no D, N, or Command Backspace and naming none of them. 302 tests pass (core 25, engine 159, desktop 118), and every package's typecheck is clean.
- [x] Live: `scripts/live.mjs --check manage`, keys only but one hover, no deploy. The hovered tab read `02 · FEATURE` and the others only their numbers. O on Bug hunt offered `DUPLICATE TO EDIT → CUSTOM 01` with rename and delete dimmed, the cursor held on duplicate, the footer read `↑ ↓ CHOOSE ↵ SELECT ESC CLOSE`, and the grid dimmed. Return wrote `bug-hunt-2.json`, named Bug hunt 2, and picked it in the custom group. The field opened holding Bug hunt 2, selected. Main refused Feature and an empty name with its reasons, the tab fell back, and the file was byte for byte the same each time. Escape in the field went back to RENAME. Night shift then saved under `bug-hunt-2` with nothing else changed. Delete armed with the line above, Escape kept the file, and Return twice deleted it, leaving no class files and the custom group empty. The class files were read after each step. $0. `--check groups` and `--check custom --no-deploy` passed again, $0. The `gunsmith` check now duplicates through the menu and was not rerun, because it deploys.
- [x] Perf: key to paint for the menu's rename save and delete confirm, against the screen's 100 ms gate. Result: pass. 7 runs each (`scripts/perf-manage.mjs`, 100 skills), every rename and delete read back from disk. Rename: the tab's new name 11.8 ms median (range 8.6 to 15.6), and main's answer painted 29.4 ms (24.9 to 31.2), with its commit at 12.1 ms (9.0 to 16.3). Delete confirm to the tabs without the class 17.8 ms median (15.6 to 22.3), with its commit at 5.4 ms (2.8 to 7.8): the delete and `classes.list`. The rest is waiting for frames.

### PR17. Gunsmith list keeps mounted skills (review gated)

- [x] Depends on: PR16.
- [x] Files: `renderer/gunsmith/{gunsmithReducer.ts,Gunsmith.tsx,gunsmith.css}`, tests, `scripts/{live,perf-gunsmith}.mjs`.
- [x] Change: the gunsmith's skill list keeps mounted skills, as Call of Duty's attachment picker keeps the equipped part, and as artboard `7 · Gunsmith v4` draws it. `skillList` is every mountable skill in catalog order, each row with its mount or null, derived from the class's attachments and never stored. A mounted row reads `✓ MOUNT 03` in the accent colour, with a brighter name and border. Return on a free row mounts it on the next free mount, as before. Return on a mounted row changes nothing and reads "SIMPLIFY is already on mount 03. ⌫ unmounts it." Backspace or Delete on a mounted row sends the rail's `unmounted` edit for that mount, and does nothing on a free row. The list no longer shrinks, so the focus stays on the same skill after a mount or unmount, and `clampFocus` is gone. The line under the list reads `4 MOUNTED · 8 FREE` and the focused row's position, `05 / 12`, replacing `n OF m NOT MOUNTED` above the list. The footer names only the key that acts on the focused row: `↵ MOUNT IN 05`, `ALL 10 MOUNTED` when every mount is full, or `⌫ UNMOUNT` on a mounted row and on the rail. The detail chip names a mounted row's mount, and the rail previews the next mount only from a free row. Left out: the board's category tabs and the category tags on free rows, because the catalog has no skill categories.
- [x] Unit: the list holding mounted skills with their mounts and keeping its length after a mount; Return mounting a free row with the focus kept on the skill, and refused on a mounted row with the mount named; Backspace and Delete unmounting a mounted row with the focus kept, and doing nothing on a free row; a built-in refusing Return and Backspace on the list; the counts and position under the list through a mount and an unmount; and the footer on a free row, a full class, a mounted row, and the rail. 308 tests pass (core 25, engine 159, desktop 124), and every package's typecheck is clean.
- [x] Live: `scripts/live.mjs --check custom --no-deploy`, keys only but one click. In the gunsmith on Custom 1, the footer read `↵ MOUNT IN 01`, and Return mounted dataviz, whose row stayed focused and read `✓ MOUNT 01` with the footer at `⌫ UNMOUNT`. Down and Return mounted artifact-diagramming on mount 02. Up and Return on dataviz was refused with "DATAVIZ is already on mount 01. ⌫ unmounts it." Backspace unmounted it from the list: its row read `↵ MOUNT 02`, and artifact-diagramming closed up onto mount 01. The line under the list read `1 MOUNTED · 32 FREE` and `01 / 33`. Command S wrote `["artifact-diagramming"]` to the class file, read back from disk. The click on filled mount 01 still unmounted it, and Command S wrote no mounts. The rest of the check passed as in PR15. $0. The `gunsmith` check now expects simplify to read `✓ MOUNT 03` and was not rerun, because it deploys.
- [x] Perf: key to paint against PR5's 100 ms gate. Result: pass. 7 runs each (`scripts/perf-gunsmith.mjs`, 100 skills). Open 18.4 ms median (range 14.0 to 22.9). Mount from the list 11.9 ms (10.1 to 14.2), and unmount from the list 9.7 ms (7.9 to 12.4). React's commit lands 0.5 to 2.5 ms after the mount or unmount key, and 2.3 to 5.0 ms after R. The rest is waiting for the second frame.

### PR18a. Builds: data

- [x] Depends on: PR13.
- [x] Files: `core/{schema,ipc}.ts`, `engine/store.ts`, `main/handlers.ts`, tests.
- [x] Change: a build is a named, saved set of skill mounts, as a blueprint is in Call of Duty. It names no model, so any class can equip it. `Build` and `BuildId` in core, with `parseBuild`, which shares the class's mount check and reuses its errors, and `newBuild`, which takes the first free id and name as `userCopy` does. `checkNameFree` now takes a class or a build. The store keeps builds in `builds/` beside `classes/`, with `builds`, `saveBuild`, and `deleteBuild`. Main answers `builds.list`, `builds.create`, `builds.save`, and `builds.delete`. A deleted build's id is free again, unlike a class's: no deploy or class records a build's id, so a new build cannot inherit anything. No built-in builds, and no screen.
- [x] Unit: in core, the parse accepts zero to ten mountable skills and refuses an empty name, eleven skills, a skill that is not mountable or not in the catalog, and a malformed build, each worded for a build; a taken name is refused ignoring case and spaces; `newBuild` picks the id and name apart. In the engine, builds list by id, a save replaces, a second delete changes nothing, and a broken file names itself. In main, through `dispatch`: create saves Build 1 then Build 2 and lists them with no problem; save renames under the same id; an empty or taken name, eleven skills, and an unmountable or unknown skill are refused with the rule and nothing is written, on save and on create; delete is idempotent and frees the id; a build's mounts save onto a class on Opus and on Haiku through `classes.save`, and stay after the build is deleted. 293 tests pass, and every package typechecks.
- [x] Live: none, no screen yet. The commands have no caller until the builds screens land.
- [x] Perf: none, no screen yet. Each command reads the builds folder once or twice, as the class commands read theirs.

### PR18b. Builds: screens (review gated)

- [x] Depends on: PR17 and PR18a.
- [x] Files: `renderer/loadouts/{loadoutsReducer,slotEditors}.ts`, `renderer/loadouts/{Loadouts,SlotPicker}.tsx`, `renderer/loadouts/loadouts.css`, `renderer/gunsmith/{gunsmithReducer.ts,Gunsmith.tsx}`, tests, `scripts/{live,perf-editors}.mjs`.
- [x] Change: builds get their screens, as Call of Duty equips a blueprint with a weapon, and as artboard `9b · Lead model picker v1` draws it. The loadouts model holds `builds`, listed with the classes and again after each build command. The lead model picker gains a builds column: `BUILDS · ANY MODEL`, `+ NEW BUILD`, then a card per build with its name, `n OF 10`, a small rail made of the gunsmith's rail cells, and its skills. A build with a problem is dimmed with the rule as its note, and main still judges an equip. The picker's focus is one value, `PickerFocus`: `list`, `tune` with its row, or `builds`, `renaming`, and `deleting` with a row of the column. It replaces the `tuning` field, so the keys cannot be in a tune row and the builds column at once. Rows are read from `builds` each time, never copied. Right moves from the models to the builds column, on its first build, and Left moves back. Return on a build sends one `classes.save` with the focused model, its tuned effort, and the build's mounts. Return on `+ NEW BUILD` sends `builds.create` with the class's mounts and points the column at the new build. A class with no mounts is refused with a reason, as the gunsmith refuses an empty rail. N renames in place: Return sends `builds.save`, the field stays open until main answers so a refused name can be fixed, and Escape cancels. Backspace arms a delete, "⌫ again deletes REVIEW PASS. Esc keeps it."; a second Backspace sends `builds.delete`, and any other key disarms. R still equips and opens the gunsmith, with the build when one is focused. The compare strip's MOUNTS row reads `4 · NO BUILD CHOSEN`, or `4 → 3` and the build's name, and the chip names the build. The footer shows only what works where the focus is. A notice now clears on the next move in a picker, as it does on the grid. In the gunsmith, B saves the draft's mounts, saved or not, through `builds.create`, and reads "Saved as Build 1."; an empty rail is refused. A built-in may save its mounts as a build, because a build is not the class. Left out: FAST MODE, which is out of scope.
- [x] Unit: the column's rows, `+ NEW BUILD` and a build with a problem among them, and no column on another picker; Right and Left between the columns, with Up and Down held at the column's ends; Escape leaving with nothing sent; Return on a build sending one `classes.save` with Sonnet, its tuned medium, and the build's mounts, and a broken build sending and refused by main; R equipping the build, or the model alone from `+ NEW BUILD`, then opening the gunsmith; the compare strip's MOUNTS row; `+ NEW BUILD` sending `builds.create` with the class's mounts and focusing the new build, and refused on a class with none; rename sent trimmed, refused with the field kept, cancelled, and unchanged; delete armed with its note, confirmed and landing on the next build or `+ NEW BUILD`, and disarmed by Escape and four other keys; the footers in every focus; the gunsmith's B from the list and the rail, with the unsaved mount, refused on an empty rail, allowed on a built-in, and in the footer. 347 tests pass (core 29, engine 162, desktop 156), and every package's typecheck is clean.
- [x] Live: `scripts/live.mjs --check builds`, keys only, no deploy. C made Custom 1 and R opened it in the gunsmith. B on the empty rail read "The rail is empty. Mount a skill to save a build." Return mounted dataviz and Down and Return artifact-diagramming, and B read "Saved as Build 1." and wrote `builds/build-1.json` with `["dataviz","artifact-diagramming"]`; the class file kept no mounts. In the lead model picker, Right focused Build 1 and the footer turned from `→ BUILDS` to `← MODELS` and `N RENAME`; Left went back. Sonnet, then Right, previewed `MOUNTS 0 → 2 BUILD 1`, and Return wrote `{"model":"sonnet","effort":"high","attachments":["dataviz","artifact-diagramming"]}` to the class file. N and an emptied name were refused by main with "A build needs a name", the field stayed, and the file kept Build 1; Review pass then saved to the file. Backspace read "⌫ again deletes REVIEW PASS. Esc keeps it.", Escape kept it, and Backspace twice deleted the file, the column landing on `+ NEW BUILD` and the class keeping the mounts. $0.
- [x] Perf: key to paint against the screen's 100 ms gate. Result: pass. 7 runs (`scripts/perf-editors.mjs`, 20 saved builds), every equip read back from the class file, alternating a 3-mount and a 5-mount build. Lead picker open 9.4 ms median (range 6.8 to 15.7). Right into the builds column 12.3 ms (5.5 to 13.9), and a move in it 11.3 ms (9.1 to 12.8). Equip a build 12.2 ms (6.5 to 13.2), and main's answer painted 28.7 ms (20.0 to 29.9). React's commit lands 0.4 to 7.3 ms after the key, the most on opening the picker with its 20 cards, and the rest is waiting for the second frame. Secondary 1 and melee stayed under the gate: secondary 1 open 8.5 ms median, melee equip 10.3 ms.

### PR19. Gunsmith saves on mount (review gated)

- [x] Depends on: PR18b.
- [x] Files: `renderer/gunsmith/{gunsmithReducer.ts,Gunsmith.tsx,gunsmith.css}`, tests, `scripts/{live,perf-gunsmith}.mjs`.
- [x] Change: mounting a skill saves it, as Call of Duty's create-a-class does and as PR14 made picking a slot value save. The gunsmith's draft is gone: `Model.draft`, `isDirty`, `saveRequest`, the `save` action, Command S, the `UNSAVED` tag, and the `⌘S SAVE` hint. The model holds `saved`, the class as main last confirmed it, and `saving`, the class as last sent to `classes.save`, and the screen shows `shown`, `saving ?? saved`. Return on a free row, Backspace or Delete on a mounted row or the rail, and a click on a filled mount each make an `Edit`. `editRequest` checks it against the same rules as before and applies it to the shown class, so a key pressed while a save is on its way builds on it, and two quick mounts send two saves, each with the class so far. The screen sends `sent` and `classes.save` at once. `saved` makes the class the saved one and clears `saving` only if it is still the class sent, so a later send stays shown. `save-refused` clears it the same way and shows main's reason, so the mount reverts. A built-in still refuses every edit with the read-only notice and sends nothing. B saves the shown class's mounts as a build, a mount on its way included. Escape goes back at once, and the loadouts screen lists the classes again and selects the class. The footer's left side reads `⇥ NEXT` and `B SAVE AS BUILD`, and Command and Control keys are no longer read.
- [x] Unit: Return sends the class with the mount, which parses, and shows it before main answers, and `saved` makes it the saved class; Backspace on a mounted row and Delete on the rail send the class without that mount; a refused save puts the saved class back with main's reason; two quick mounts send two saves, each on the class as shown, and the second stays shown when the first is saved or refused; a built-in refuses every edit and sends nothing; a refused edit (a full rail, a mounted row, an empty mount, a skill not mountable) sends nothing; Escape closes with a save on its way; Command S and Control S are not read, and no footer names `⌘S`; B saves the shown mounts, one on its way included. 350 tests pass (core 29, engine 162, desktop 159), and every package's typecheck is clean.
- [x] Live: `scripts/live.mjs --check custom --no-deploy`, keys only but one click, the class file read back from disk after every key and no key Command S. In the gunsmith on Custom 1 on Haiku low, the footer read `⇥ NEXT B SAVE AS BUILD ↵ MOUNT IN 01 ESC BACK`, with no UNSAVED tag. Return wrote `["dataviz"]`, and the notice read "Saved Custom 1." Down and Return wrote `["dataviz","artifact-diagramming"]`. Return on dataviz was refused with "DATAVIZ is already on mount 01. ⌫ unmounts it." and the file was byte for byte as before. Backspace on the list wrote `["artifact-diagramming"]`. Return, Down, Down, and Return pressed with no wait between them wrote `["artifact-diagramming","dataviz","artifact-capabilities"]`. A click on filled mount 01 wrote `["dataviz","artifact-capabilities"]`, and Backspace on the rail wrote `["artifact-capabilities"]`. The last Backspace and Escape at once: the loadouts screen selected Custom 1 with an empty rail, and the file held no mounts. The rest of the check passed as in PR14. $0. `--check builds`: each of the two mounts was on disk as its key was pressed, B wrote Build 1 with both, and two Backspaces on the rail unmounted them from the class file while Build 1 kept them, so the compare strip still read `MOUNTS 0 → 2 BUILD 1`. The rest passed as in PR18b. $0. The `gunsmith` check no longer presses Command S, and was not rerun, because it deploys.
- [x] Perf: key to paint, and main's answer painted, against PR5's 100 ms gate. Result: pass. 7 runs each (`scripts/perf-gunsmith.mjs`, 100 skills), the class file read back after every mount and unmount. Open 18.3 ms median (range 15.0 to 21.8). Mount from the list 11.6 ms (9.2 to 12.7), and main's answer painted 19.8 ms (17.3 to 29.3). Unmount from the list 11.8 ms (9.7 to 12.3), and main's answer painted 26.4 ms (18.6 to 28.9). React's commit lands 0.5 to 1.5 ms after the key, before main answers, so the save adds nothing to key to paint, in line with PR17's medians of 11.9 and 9.7 ms. The answer's further 8 to 17 ms is the IPC round trip, main's parse and write, and a second pair of frames.

### PR20. Fix: DEFAULT model and refusal wording

- [x] Depends on: PR19.
- [x] Files: `core/{schema,ipc}.ts`, `main/handlers.ts`, `renderer/bridge.ts`, tests, `scripts/live.mjs`.
- [x] Change: two bugs a user saw. The session's model list starts with `{"value":"default"}`, the account's default model, which a class cannot pin, and `catalogFromSession` copied it, so the lead, secondary and melee pickers offered DEFAULT. It now leaves that entry out, and `Catalog.cached` and `refresh` both build through it. Main's rule refusals read "BuildRejected A build needs a name", because `describeError` put every failure's tag in front. `CommandError` gets `refused: { message }`, a rule the user broke, already worded for a screen. `toCommandError` answers `ClassRejected` and `BuildRejected`, whose message comes from `describeLoadoutError`, as refused, from one set of tags, and `describeError` shows it as is. Every other error stays failed with its tag, which a message made of the error's fields, such as `ClassNotFound {"id":"gone"}`, needs.
- [x] Unit: a source listing `default` gives a catalog without it, the other models in order; through `dispatch`, a taken or empty class name, a broken slot, and an empty, taken or unmountable build come back as refused with the bare sentence, and a built-in's rename stays failed with `ReadOnlyClass`; through `invoke`, the renderer shows a refused envelope as the sentence and a failed one as tag and message. 353 tests pass (core 30, engine 162, desktop 161), and every package's typecheck is clean.
- [x] Live: `scripts/live.mjs --check custom --no-deploy` on a fresh root, whose `catalog.json` from the real session starts with `{"value":"default",...}`. The lead model picker offered `opus, fable, sonnet, haiku, claude-fable-5-1, ...` and the melee picker `none, opus, fable, sonnet, haiku, ...`, neither with default. $0. `--check builds`: the emptied build name's notice read "A build needs a name". $0. `--check manage`: "Another class is already named Feature" and "A class needs a name". `--check melee`: "The melee fallback opus is the primary weapon's model. Pick another, or none". $0 each. The `gunsmith` check now expects `refused` and was not rerun, because it deploys.
- [x] Perf: none. One filter over a dozen models when the catalog is read, and one set lookup per failed command.

### PR21. Mission briefing slash commands and gunsmith category tabs

- [x] Depends on: PR20.
- [x] Files: `core/{schema,compile}.ts`, `engine/sessions.ts`, `cli/main.ts`, `main/main.ts`, `renderer/{chatReducer.ts,rows.tsx}`, `renderer/loadouts/{Loadouts.tsx,loadouts.css,slash.ts}`, `renderer/gunsmith/{gunsmithReducer.ts,Gunsmith.tsx,gunsmith.css}`, tests, `scripts/live.mjs`.
- [x] Change: the briefing reads MISSION BRIEFING. Typing `/` offers the catalog's slash skills, meaning every command the SDK does not mark `builtin` plus every skill the model can list. ↑ ↓ pick one and Tab or Return completes it. Claude Code expands only a slash command that leads a message (measured: `/pstack:bro /show-me x` expands bro alone). So a briefing that opens with `/` deploys as two turns, `compile`'s `opening`: first the operator alone, told the task comes next, then the briefing as typed. The chat hides the operator's message. User-only skills (`disable-model-invocation`, such as show-me) are slash commands, not mounts, since the `skills` allowlist only filters what the model can fire. A typed command still expands with the allowlist set (measured). Each catalog skill carries a `category` from one table in core, and unknown skills get `other`. The gunsmith shows `7 · Gunsmith v4`'s tabs: ALL, then each category that has a mountable skill. Q and E switch tabs, the active tab carries its count, and free rows on ALL carry their category. Main refreshes the catalog on launch, so a skill installed since the last deploy shows up.
- [x] Unit: `catalogFromSession`'s slash and category fields; `opening` for a briefing that leads with a command and one that only mentions one; `slashMatches` ranking and closing; tabs, Q and E wrapping from the first row, and a mount from a tab.
- [x] Live: `scripts/live.mjs --check slash`, keys only, on a fresh root. ALL 33 with QUALITY to META, pdf tagged FILES, no show-me or pstack rows. E showed the four quality skills and Q went back. `/show` offered `/show-me`, and Tab completed it with the caret kept. The Haiku deploy sent the operator alone, then `/show-me what a monad is, in two sentences`. The transcript held show-me's expansion, and the chat showed one user row, `You · Mission Briefing`. Two turns, $0.0102.
- [x] Perf: none measured. One filter per keystroke over about 75 skills while the briefing starts with `/`.

### PR22. Class imagery: art and the loadouts screen (review gated)

- [x] Depends on: PR21.
- [x] Files: `renderer/art/{kit.ts,kit.test.ts,Art.tsx,art.css}`, `renderer/loadouts/{Loadouts.tsx,loadouts.css}`, `PLAN.md`, `IMPLEMENTATION.md`.
- [x] Change: `kitOf` and its three rules, four guns, ten parts, eight equipment items, and the knife. The primary tile's grey bar and slots become the gun with its parts. Secondaries, melee, tactical, and lethal tiles show their picture behind their text. The hero draws the selected slot large, and the primary with a callout naming each mount.
- [x] Unit: `assignParts` gives distinct parts, keeps a part for the skill that names it, and fits any ten mounts. `gunFamily` matches in any case and is null for an unknown alias. `equipmentFor` picks from its slot's set and its picks are pinned, so a changed hash fails. `kitOf` for Bug hunt. Result: 13 tests pass, and the whole suite's 379.
- [x] Live: `scripts/live.mjs --check loadouts` passed every step, with one Feature deploy for $0.35. A screenshot of Bug hunt shows the rifle with its four parts on the primary tile, the bare Haiku and Fable guns on the secondaries, and the hero's callouts naming code review, security review, simplify, and run. A user class with melee and both MCP slots showed the knife, a flashbang for codegraph, and a claymore for github.
- [x] Perf: none measured. `kitOf` runs once per tile per render over at most ten mounts.

### PR23. Class imagery: the gunsmith bench (review gated)

- [x] Depends on: PR22.
- [x] Files: `renderer/gunsmith/{Gunsmith.tsx,gunsmith.css}`, `renderer/art/Art.tsx`.
- [x] Change: the gun fills the space between the skill's description and the rail, and replaces the faded model name that stood above the rail. A free row previews, dashed, the part it would take if mounted next. A focused mount draws its part bright. Each rail slot names its part. The underbarrel part reads FOREGRIP, because UNDERBARREL does not fit a rail slot.
- [x] Unit: none added. The preview is `assignParts` on the mounts plus the row, which PR22's tests cover.
- [x] Live: `scripts/live.mjs --check gunsmith` passed every step, with one Haiku deploy for $0.0092. A screenshot of Bug hunt shows the optic, laser, suppressor, and foregrip with callouts, and Dataviz previewed as a dashed perk charm. Focusing mount 04 drew the foregrip bright.

### PR24. Class imagery: the operator and the workspace

- [x] Depends on: PR23.
- [x] Files: `renderer/art/{operator-poteto.jpg,CREDITS.md,Art.tsx,art.css}`, `renderer/loadouts/{Loadouts.tsx,loadouts.css}`, `renderer/workspace/Equipped.tsx`, `renderer/theme.css`.
- [x] Change: the operator tile and hero show the portrait, 290 by 330 and 39 KB. The equipped panel shows the primary gun as a bare outline above its rail.
- [x] Live: on this head, `--check loadouts` passed every step ($0.08) and `--check gunsmith` passed every step ($0.0024). The gunsmith check ends in the workspace, and its screenshot shows the Haiku outline in the equipped panel.

### PR25. Class imagery: the renders, and rendered equipment, knife, and part icons (review gated)

- [x] Depends on: PR24.
- [x] Before any work: the user chose what each of the 19 standalone images shows, image by image, and a real firearm for each of the four guns, on 2026-12-02. The tables under "Rendered art" hold the answers.
- [x] Files: `scripts/{render-art.mjs,finish-art.mjs,live.mjs}`, `renderer/art/{renders/*.webp,Art.tsx,art.css,CREDITS.md}`, `renderer/gunsmith/{Gunsmith.tsx,gunsmith.css}`, `package.json`, `pnpm-lock.yaml`, `.gitignore`, `IMPLEMENTATION.md`.
- [x] Change: all 23 renders under "Rendered art", finished into 29 files, and the equipment, knife, and rail icons drawn from them. The guns and add-ons are rendered and finished but not drawn yet: PR26 draws them. The user asked for a best attempt here, with the pictures refined, and every combination of attachments tested, in a later session. Rendering went in three steps:
  1. **Fit test.** The bare `opus` gun came out as asked: an M200 with its carry handle and fluted barrel, and nothing attached. The optic came back as a front view and the suppressor at three quarters, so the add-on prompt now asks for an exact side-on view, and both were redone. Laid on the gun at their anchors and real sizes, the three parts matched its materials and scale. Their edges were blue from the cool rim light, which became neutral.
  2. **Cut test.** `frag` cut cleanly, its ring's opening included, but came back segmented, small in the frame, and with a light fringe on its lower edge. The prompt asks for a smooth sphere and a fuller frame, and the edge cleanup widened from 1 px to 3. The second frag passed on both grounds.
  3. **The rest.** 22 renders: the 18 not yet made, the optic again for its ground line, and the gun, suppressor, and foregrip again under the neutral rim light. All came back usable. The weakest, for the later session: the optic is a plain box with no lens showing, the charm has an odd shape, the claymore keeps a faint ground line, and the knife's bright cutting edge is ragged where it nearly matched the backdrop.

  Spend on the Hobby team: $1.05 of the $1.30 cap. That is 30 images at $0.035, of which 7 were retakes, and the balance went from $4.825 to $3.775.
- [x] Unit: none. A missing key fails `tsc` and a missing file fails `node build.mjs`. Typecheck passes, and the desktop suite's 185 tests pass.
- [x] Live: `scripts/live.mjs --check art` passed every step for $0. The heroes drew all eight equipment items and the rendered knife for each of four classes, with the name on the blade. The gunsmith rail showed a different icon on each of nine mounts and the perk's icon at 60% opacity on the previewed slot, and every `<img>` and SVG `<image>` loaded. On this head, `--check loadouts` passed every step ($0.35) and `--check gunsmith` passed every step ($0.0092).
- [x] Perf: the 29 shipped files total 548 KB, under the 900 KB cap.

### PR26. Class imagery: lifelike guns with add-on parts placed on them (review gated)

- [x] Depends on: PR25, for the gun and add-on renders and `finish-art.mjs`.
- [x] Files: `renderer/art/{Art.tsx,art.css,renders/sizes.json}`, `renderer/loadouts/loadouts.css`, `scripts/{finish-art.mjs,trace-region.mjs,live.mjs}`, `IMPLEMENTATION.md`.
- [x] Change: `<Weapon>` as "Drawing them" describes. Each family's gun is its render: the CheyTac M200 for `opus`, the AK-47 for `sonnet`, the HK UMP45 for `haiku`, and an ACR-pattern rifle for `fable`. The anchors were measured on gridded copies of each render and the regions traced with `trace-region.mjs`, then checked on the `--check art` screenshots. The user asked for a best first attempt, with the pictures refined and every combination of attachments tested in a later session. Weakest, for that session: the suppressor sits over the ACR's flash hider and the M200's slotted muzzle instead of replacing them; the 8 cm optic looks small on the M200, which is its real size; the cartridges sit over the magazine's side rather than in it, and spill past the UMP45's narrow magazine; the laser hangs from the AK-47's cleaning rod, which has no rail; the AK-47's optic sits on its curved dust cover; the UMP45's stock region fills its skeleton opening; and on the UMP45, the tallest frame, callout text is about 11 px in the hero against 14 px on the others.
- [x] Unit: none. `Record<AddOn, Point>`, `Record<AddOn, …>` in `addOnArt`, and `Record<BuiltIn, ReadonlyArray<Point>>` refuse a gun without an anchor, an add-on without a picture, or a built-in without a region, and `kitOf` is unchanged. Typecheck passes, and the desktop suite's 185 tests pass.
- [x] Live: `--check art` passed every step for $0. Its screenshots show each family with all ten mounts on a tile, in the hero with callouts, and in the gunsmith, with no add-on floating off a gun. A focused add-on glows, a focused built-in's region is outlined with a glow and no other region is, a free add-on previews greyed at 45%, and a free built-in previews dashed. The unmarked gun is the M200, greyed and dimmed, and the equipped panel's thumb draws the bare M200. On this head, `--check loadouts` passed every step ($0.0992) and `--check gunsmith` passed every step ($0.0030).

### PR27. Enlarge chat pictures, a pre-match countdown, and archiving from the sidebar

- [x] Depends on: PR3, for `workspaces.archive`.
- [x] Files: `packages/core/src/ipc.ts`, `main/{handlers,handlers.test}.ts`, `renderer/{App,Sidebar,PreMatch,rows}.tsx`, `renderer/theme.css`, `scripts/{replay-main,session-ui}.mjs`.
- [x] Change: an image or mermaid diagram in a reply has an enlarge button at its top right, which opens it as large as the window allows. A click or Escape closes it. A deploy covers the window with a five-second countdown modelled on a Call of Duty match start: the class's name as the mode, the briefing as the objective, the repo as the map, a numeral that pops in with a tone each second, and a bar that drains. The chat subscribes and draws under it, and the countdown fades at zero. It cannot be skipped, and leaving the chat ends it. A sidebar row shows ARCHIVE on hover. `workspaces.archive` gains `confirmDirty`, so a worktree with uncommitted changes asks first, and ARCHIVE ANYWAY discards them. Archiving the open workspace opens the next live one, or the loadouts screen when none is left. The branch is kept, and the sidebar has no list of archived workspaces.
- [x] Unit: `workspaces.archive` in main refuses a dirty worktree as `DirtyWorktree` and removes it with `confirmDirty`, keeping the branch. Typecheck passes, and the desktop suite's 186 tests pass.
- [x] Live: `scripts/session-ui.mjs` passed every step for $0, over `replay-main.mjs`, which can now deploy and archive. The countdown started at 5 with the chat's rows already drawn under it, read 3 after 2.2 s, and was gone 5.56 s after the deploy. Both lightboxes filled the window and closed on Escape. The dirty workspace asked before archiving, and archiving the last open one opened the loadouts screen. `chat-visuals.mjs` still passes.

### PR28. Model picker art and stats, and Opus and Fable swap guns (review gated)

- [x] Depends on: PR26.
- [x] Files: `renderer/art/{Art.tsx,renders/gun-opus.webp,renders/gun-fable.webp,renders/sizes.json}`, `renderer/loadouts/{modelStats.ts,modelStats.test.ts,slotEditors.ts,SlotPicker.tsx,Loadouts.tsx,loadouts.css}`, `scripts/{render-art.mjs,live.mjs}`, `PLAN.md`, `IMPLEMENTATION.md`.
- [x] Change: at the user's request, Opus and Fable swap guns: Opus draws the ACR and Fable the M200. The two renders swap file names and the two gun records swap keys, so `gun-<family>.webp` is still each family's gun. A model naming no family keeps the greyed M200, which is now Fable's. Every slot picker draws the focused option's picture where the detail column was empty, the same picture the class's tile draws, so the lead picker shows the gun with the class's mounts and callouts. A model option also shows its stats under the gun: cost per million tokens and context window as text, then SWE-bench Pro, Terminal-Bench 4.0, and Humanity's Last Exam with tools as bars, each a score over the best score in the table. `modelStats.ts` holds one row per model id, and a bare alias reads its family's newest. A score Anthropic did not publish on that benchmark version reads NOT PUBLISHED: every model before the 5.5 generation but Fable 5.1 on Terminal-Bench 4.0, Opus 4.6 on SWE-bench Pro, and Haiku 4.5 on all three. The scores are from press coverage of Anthropic's launch tables on 2026-12-02, unchecked against the system cards.
- [x] Unit: `modelStats.test.ts` covers a bare alias, an older id's own stats, a `[1m]` suffix and a snapshot date, an id not in the table, and bar scaling. Typecheck passes, and the desktop suite's 190 tests pass.
- [x] Live: `--check art` passed every step for $0. It now opens the lead model picker for each family, walks to the first option naming it, and checks the right gun and five stats, then walks the Opus picker to `claude-opus-4-8` and checks its $5 and $25 price and that Terminal-Bench reads NOT PUBLISHED. `--check loadouts` and `--check gunsmith` were not run, since each deploys and costs money.
- [x] Perf: the two renders swapped names, so the shipped art's size is unchanged.

### PR29. Modern Warfare 2 menus, and deploy moves to a main menu (review gated)

- [x] Depends on: PR28.
- [x] Files: `renderer/menu/*`, `renderer/mainMenu/*`, `renderer/loadouts/{Loadouts.tsx,loadoutsReducer.ts,loadouts.css,*.test.ts}`, `renderer/{App.tsx,theme.css}`, `scripts/{menus.mjs,menus-ui.mjs,perf-classes.mjs,live.mjs,session-ui.mjs,perf*.mjs,chat-visuals.mjs,slash-composer.mjs}`, `IMPLEMENTATION.md`.
- [x] Change: the app opens on a main menu drawn as Modern Warfare 2 (2009) draws its menus: a grey smoke backdrop with an ochre glow, a lit left column of right-aligned capitals, a black slashed bar on the focused row, and rules that fade in from the left. Paper artboard `10 · Create a class · MW2 menu style` is the reference. The menu's rows are GAME MODE, BRIEFING, CREATE A CLASS, and DEPLOY. GAME MODE lists recent repos, read from `loadout.repos` in local storage and from the workspaces' repos, then a NEW DIRECTORY field. DEPLOY refuses without a repo or a briefing, otherwise lists custom classes then defaults with the class summary beside them, and Return deploys through the existing path and countdown. `workspaceId`, `DeployRequest`, and `deployRequest` moved from the loadouts reducer to the main menu's. Create a Class lists custom classes only and no longer deploys or holds a briefing or repo, so the class groups, the tile grid, and the deploy strip are gone. A class opens to its slots, PRIMARY WEAPON to AMMO, and Return opens the slot's picker or the ammo editor. Escape steps back a level, then to the main menu. The chat, sidebar, and gunsmith keep their styling.
- [x] Unit: `mainMenuReducer.test.ts` covers the deploy refusals, class order, the request, history merge, dedupe, and cap, and junk in local storage. The loadouts tests were rewritten for one list of custom classes and the slot list. The desktop suite's 201 tests pass.
- [x] Live: `scripts/menus-ui.mjs` passed its 23 checks for $0 at 1440×900, 1440×680, and 1100×680 (`--size`). With `--deploy` it deployed a Haiku class once for $0.0082, the countdown showed the class and briefing, and the chat got the reply. `session-ui`, `chat-visuals`, `slash-composer`, `perf-classes`, `perf-editors`, and the $0 `live.mjs` checks passed. `perf-manage` and `perf-gunsmith` fail at their first save because main refreshes `catalog.json` at launch and replaces the fake catalog they write, which predates this change. `perf-deploy`, `perf-continue`, and the paying `live.mjs` checks were moved to the new flow and not run.

### PR30. The rest of loadout in the Modern Warfare 2 menu style (review gated)

- [x] Depends on: PR29.
- [x] Files: `renderer/gunsmith/{Gunsmith.tsx,gunsmith.css}`, `renderer/loadouts/{SlotPicker.tsx,Loadouts.tsx,loadouts.css,slotEditors.ts,editing.test.ts}`, `renderer/menu/{MenuScreen.tsx,MenuList.tsx}`, `renderer/{App.tsx,Chat.tsx,Sidebar.tsx,PreMatch.tsx,theme.css,mermaid.ts}`, `renderer/workspace/Equipped.tsx`, `scripts/live.mjs`, `IMPLEMENTATION.md`.
- [x] Change: Paper artboards `11 · Gunsmith`, `12 · Slot picker · Lead model`, `13 · Workspace`, and `14 · Pre-match countdown`, each `· MW2 menu style`, are the reference. Every screen now sits on the menus' smoke backdrop with white condensed capitals and the black slashed focus bar. The gunsmith and the slot pickers use the menu's lit column: right-aligned rows with their mount, note, or category to the left, the focus bar on the selected row, and the detail, gun, rail or stats, and a black panel beside it. A picker is titled after its Create a Class row (PRIMARY WEAPON, SECONDARY WEAPON 1) with what it holds above (LEAD MODEL, WORKER MODEL), and the primary weapon's builds are rows under its models, the focused build's mounts at the column's foot. The workspace puts the sidebar in a lit column with the focus bar on the open workspace, messages and the composer in black panels with a white edge, tool calls in dark strips with a fired skill in white, a permission request as a menu popup, and ammo in a black panel. The countdown shows the class and briefing in the lit column and the count over the focus bar, which drains like a fuse. `Backdrop` takes a class id, `FocusBar` is exported, and a shared `Prompts` draws a screen's key hints. The olive theme's tokens are gone; `--mw2-removed` colours removed lines.
- [x] Unit: the picker title test reads PRIMARY WEAPON and SECONDARY WEAPON 1 and 2. The desktop suite's 201 tests pass, with core's 34 and engine's 165.
- [x] Live: `live.mjs` `--check groups`, `custom --no-deploy`, `melee`, `builds`, `art`, and `manage` passed for $0, with the lead picker's title check now reading PRIMARY WEAPON. `menus-ui`, `session-ui`, and `chat-visuals` passed. Screenshots of the gunsmith, the primary and secondary pickers, the workspace with every row kind, and the countdown were checked against the artboards at 1440×900. The paying checks were not run.

### PR31. Matt Pocock as a second operator, exclusive with Poteto mode

- [x] Depends on: PR30.
- [x] Files: `core/src/{schema.ts,compile.ts,*.test.ts}`, `engine/src/{catalog.ts,sessions.ts,catalog.test.ts}`, `cli/src/main.ts`, `desktop/src/main/{handlers.ts,main.ts}`, `renderer/loadouts/{slotEditors.ts,SlotPicker.tsx,loadoutsReducer.ts,slash.ts,loadouts.css,*.test.ts}`, `renderer/mainMenu/{Briefing.tsx,mainMenuReducer.ts,mainMenuReducer.test.ts}`, `renderer/{Composer.tsx,SlashMenu.tsx,chatReducer.ts}`, `renderer/gunsmith/{gunsmith.css,gunsmithReducer.test.ts}`, `renderer/art/{Art.tsx,CREDITS.md,operator-pocock.webp}`, `scripts/{render-operator.mjs,finish-operator.mjs,operator-ui.mjs,slash-composer.mjs}`, `IMPLEMENTATION.md`.
- [x] Change: `OperatorPack` adds `matt-pocock`. The `operators` table names each operator's plugin, its marketplace, and its command, null for Matt Pocock. A session turns every other operator's plugin off through `settings.enabledPlugins`, so a class reaches one operator's skills. Each catalog skill carries the `operator` that owns it, and the catalog no longer depends on the operator. An operator with no command has the model fire its skills: they join `skills` beside the mounts. Poteto mode reads pstack's by path, so none of pstack's join. Matt Pocock's deploy sends the briefing alone. The OPERATOR picker lists the operators, and permissions became its tune row. The workspace's slash menu offers only the class's operator's commands. The briefing comes before the class, so it offers every operator's, and deploy refuses a briefing that opens with another operator's command. A picker's operator portrait now fits under its name, and the compare strip's labels are wide enough for PERMISSIONS.
- [x] Probe, $0: `settings.enabledPlugins: { 'pstack@cursor-plugins': false }` drops pstack's commands from 86 to 27 and its listed skill. `skills` takes only qualified names: a wildcard throws, a bare plugin name matches nothing, and a user-only or unknown name adds nothing to the listing.
- [x] Unit: compile turns off the other operator's plugin, adds Matt Pocock's skills, and sends his briefing alone. The catalog marks each plugin's skills with its operator and mounts none. The slash menu filters by operator, the operator picker equips and tunes, and deploy refuses a mismatched command. Core's 38, engine's 165, and the desktop's 210 tests pass.
- [x] Live: real idle sessions, opened with the options compile writes for each operator, $0. A Poteto mode class got 59 pstack commands and no Matt Pocock ones, and the model could fire only its mounts and `pstack:setup-pstack`, which the last change keeps out. A Matt Pocock class got 27 of his commands, no pstack ones, and his 11 model-invoked skills. `scripts/operator-ui.mjs` passed its 9 checks: both operators listed, the preview following the cursor, permissions tuned, the class file written as `matt-pocock` with `acceptEdits`, and 86 owned skills in main's catalog with none mountable. `menus-ui` passed.

### PR32. Checkpoints: rollback, undo, and fork

- [x] Depends on: PR8, for resuming a session in a new process.
- [x] Files: `core/src/ipc.ts`, `engine/src/{worktrees,store,machine,sessions}.ts` and their tests, `engine/scripts/checkpoint-live.mjs`, `main/{handlers,handlers.test}.ts`, `renderer/{App,Chat,Composer,rows}.tsx`, `renderer/{chatReducer,chatReducer.test}.ts`, `renderer/mainMenu/mainMenuReducer.ts`, `renderer/theme.css`, `scripts/checkpoints-ui.mjs`, `IMPLEMENTATION.md`.
- [x] Change: modelled on Conductor's checkpoints, which save the branch's state in a private git ref before each message and revert from a message's hover icon. Each message the user sends saves a snapshot of the worktree first: files, index, and HEAD as one commit. A snapshot git refuses, as on an unmerged index, sends the message without one. Deploy's opening messages take none. ROLLBACK on a message puts the files back, drops the message and everything after it from the chat, and resumes the next process before it, so the model forgets those turns. The message's text goes back in the composer. UNDO puts the files, the chat, and the resume point back as they were, and the composer back to its draft from before. It is offered until the next send or rollback. FORK starts a new workspace on its own branch and worktree from the snapshot, with the chat before the message, a forked transcript, and the text in its composer. The source is untouched. Copied messages keep their checkpoints under the fork's remapped uuids. Rollback and undo are the machine's `rewound` event, so a running or needs-you workspace refuses them. A send, a rollback, and an undo of one workspace take one lock in turn, and a send reads the workspace inside it, so a send made during a rollback's git work waits and then resumes at the rolled-back point. Conductor has no undo or fork. No confirm dialog: undo is the safety net.
- [x] Unit: worktrees round-trip a snapshot over real git: a modified, a staged, a new untracked, and a deleted file, an ignored file left alone, and a commit made after the snapshot undone and brought back by a second one. Sessions, over the scripted SDK, cover a send's checkpoint and prompt uuid, a send whose snapshot fails, rollback (files, rows, `resumeSessionAt` on the next open, undo offered until a send), undo, a second rollback to an earlier message after a send, fork (rows, remapped checkpoints, its own session, a rollback inside the fork), rollback refused while running, and a send made during a rollback waiting for it (that test fails without the lock). The store covers the rewind transaction, the fork's starting chat, and a database from before PR32. Core's 38, engine's 186, and the desktop's 213 tests pass.
- [x] Live: `engine/scripts/checkpoint-live.mjs` ran on Haiku through the real Sessions layer for $0.0065. It passed all 23 facts. A message made hello.txt, rollback removed it and cut the chat from 5 rows to 2, and undo brought both back. The fork's worktree had no hello.txt while the source kept it, and the fork's model answered "PELICAN NO", knowing the briefing's code word and no file. After a second rollback and a send, the source's model answered "NO", and the transcript's branch held two prompts with no trace of hello.txt. `scripts/checkpoints-ui.mjs` drove the real app over that run's state for $0 and passed its 12 checks: FORK and ROLLBACK on hover, none on the briefing, the undo notice, the composer seeded and restored, and the fork opened and listed.
- [x] Perf: a snapshot runs five git steps in a row, about 260 ms per send on this machine. It was about 500 ms before the index's commit and the files' tree were written side by side. The message's row shows before the snapshot and gains its actions after, and the snapshot runs before the turn starts, so it does not count against the time limit.

### PR33. A terminal in the workspace panel

- [x] Depends on: PR31.
- [x] Files: `core/src/ipc.ts`, `desktop/src/main/{terminals.ts,terminals.test.ts,handlers.ts,handlers.test.ts,main.ts}`, `desktop/src/preload/preload.ts`, `renderer/{bridge.ts,Chat.tsx,theme.css}`, `renderer/workspace/{Terminal.tsx,Equipped.tsx}`, `desktop/{package.json,build.mjs}`, `pnpm-workspace.yaml`, `scripts/terminal-ui.mjs`, `IMPLEMENTATION.md`.
- [x] Change: the workspace's right-hand panel has EQUIPPED and TERMINAL tabs in the gunsmith's tab style, held as the panel's state, so the tab stays when another workspace opens. TERMINAL mounts an xterm on the workspace's shell and widens the panel to `min(560px, 42vw)`. EQUIPPED keeps 336 px and everything it showed. Main owns the shells in `terminals.ts`: one map from workspace to its shell, backlog, and views, with the pty spawn injected. The real spawn runs `$SHELL -l`, or `/bin/zsh`, with `TERM=xterm-256color`, and loads node-pty on first use, so a module that fails to load fails the terminal, not the app. `Terminals` is a service, so `workspaces.archive` kills the shell after a successful archive, and closing the runtime at quit kills them all. After an exit the view prints a dim line, and Enter starts a new shell. Keys typed in the terminal stop there, except Command keys, so Command N still opens the menu. The CSP is unchanged. node-pty is a dependency and external to the main bundle, as the SDK is, and xterm is bundled by Vite.
- [x] Unit: `terminals.test.ts` drives a fake spawn: the first attach starts the shell in the given folder, a second replays the output and starts nothing, keys and resizes reach the shell, an exit tells every view and the next attach starts afresh, `kill` of a workspace with no shell does nothing, a throwing spawn answers `failed`, and the backlog keeps at most the cap from a line start. `openTerminal` refuses an unknown, archived, or creating workspace, a missing worktree, and a bad id or size. In `handlers.test.ts` a dirty refusal leaves the shell running and the confirmed archive kills it. Core's 38, engine's 192, and the desktop's 222 tests pass.
- [x] Live: `scripts/terminal-ui.mjs` passed its 14 checks for $0 on the dev build and on the `electron-builder --dir` app (`--exe`): TERMINAL widens the panel to 560 px at 1440 wide, the rows stay inside the frame's edge, `pwd` prints the worktree, EQUIPPED and back shows the same output from the same pid, `exit` prints the exited line and the pid is gone, Enter starts a shell with a new pid, and archiving ends that pid and removes the worktree, with no CSP violation. electron-builder's `@electron/rebuild` compiles node-pty for Electron and unpacks the whole package, `pty.node` and `spawn-helper` included, to `app.asar.unpacked`, where node-pty finds its helper by itself, so `electron-builder.yml` needed nothing. `session-ui` and `menus-ui` passed.

## Open questions

1. **Limiting MCP servers to the class's two.** Settled in PR1. `settings: { allowedMcpServers: [{ serverName }] }` with the tactical and lethal servers. A session with all three servers configured listed exactly the two named, and an empty list listed none, so one setting covers every class. `disabledMcpjsonServers` limited nothing, and `deniedMcpServers` works but needs every other name.
2. **Reading the catalog without spending.** Settled in PR1. A query whose streaming input has not yielded answers `initializationResult()` (models and commands), `mcpServerStatus()`, and `getContextUsage()` (the model's skill listing in `skills.skillFrontmatter`) with no message sent. `loadout run` reads it in about 830 ms from process start, in parallel with opening the class session.
3. **Fast mode.** The settings overlay left it off in run H. Out of scope until someone needs it.
4. **Per-turn cost after the first.** Run I1 opened for $0.09 and I2 for $0.26 on the same model, so the opening cost depends on the cache. The deploy button should show a range.
5. **Who owns the Recraft images.** Settled 2026-12-02 without checking the terms: Loadout is for the user's personal use, so they do not block PR25. CREDITS.md still names Recraft V4.1 through AI Gateway and points to the prompts in `scripts/render-art.mjs`. Check the terms before Loadout ships to anyone else.

## Risks

1. **Packaging.** Settled in PR3. Packaged, the SDK resolved its binary inside `app.asar`, and every session failed with `spawn ENOTDIR`, because spawn cannot enter an archive. electron-builder already unpacks the binary to `app.asar.unpacked`, so main passes that path as `pathToClaudeCodeExecutable` to Catalog and Sessions. With it, the unsigned directory build ran the full streak check. node-pty's native module and spawn helper unpack the same way with no setting (PR33). Signing and notarizing the unpacked binaries are not yet tested.
2. **Effect v4 is new.** Pin the version and expect API changes.
3. **The pstack usage count is a heuristic.** It can miss a skill Claude reads another way.
4. **Opening cost.** A class with arena or many workers opens several sessions.
