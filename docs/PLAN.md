# Loadout: a Claude Code GUI with create-a-class workspaces

Goal: a desktop app over Claude Code. Workspaces, one git worktree each, sit in a left sidebar. Chat runs down the middle. Creating a workspace opens a create-a-class screen where you equip models, skills, MCP servers, and a playbook as a named class.

"Loadout" is a working title. "Class" is the user-facing word for one saved configuration.

Designs: [Loadout · Claude Code GUI in Paper](https://app.paper.design/file/01M8N9QBMW9AZ6S19V2413YFN9). Current artboards: `6 · Loadouts v3`, `7 · Gunsmith v3`, and `8 · Workspace v3`.

## Operator and attachments

Decided 2026-11-30. pstack is the operator, not a set of attachments.

**Operator.** A booster for the whole loadout. Choosing Poteto mode brings all of pstack: its skills, its principles, its playbooks, and its rules for when to use each one. Poteto mode pulls in a pstack skill by reading its file when its rules call for it, so there is nothing to mount. The operator slot also holds the permission mode. 

**Attachments.** Skills that Claude fires itself when the task fits. You have 34 of these, such as code-review, security-review, simplify, and dataviz. A weapon mounts up to 10. Mounting puts the skill in the SDK `skills` list. Leaving it off hides it from the model in that workspace.

The gunsmith describes a skill with the `description` line from its skill file, the same text Claude reads before it loads the skill. Pros and cons were dropped on 2026-12-01, because nothing supplies them.

Skills that only a person can start, and that are not part of an operator, stay in the slash menu and are not mountable. The spike counted 8 of these.

The spike measured the cost of listing one skill to the model at about 190 tokens, and a fresh session at about 41,000 tokens whatever the class holds. So the screens show no context load number. Ammo is the budget that matters.

Scope for the first version, decided 2026-11-30:

- **A class requires an operator.** Poteto mode is the only one for now.
- **No game mode.** Poteto mode picks its own playbook from the task, so a game mode picker would only be a hint. Removed.
- **No separate objective.** What done looks like goes in the briefing, as it would in any prompt.
- **Secondary 1 and Secondary 2** replace the squad. Secondary 1 is the worker model. Secondary 2 is the reviewer model.
- **Tactical and lethal are both plain MCP slots.** The app does not label a server as read or write, and applies no different approval rule.
- **It is a standalone Electron app,** not an add-on to the Claude desktop app.
- **Perks are held for a later version.** pstack principles arrive with the operator. What a perk becomes is undecided.
- **Streaks are held for a later version.**
- **Field upgrades, which are hooks, are held for a later version.** The spike did not test hooks.

## Built-in classes

Every built-in class uses Poteto mode as its operator. They differ in models, squad, attachments, ammo, and default game mode.

| Class | Lead | Squad | Attachments | Default game mode |
| --- | --- | --- | --- | --- |
| Bug hunt | Opus high | Haiku workers × 4, Fable reviewer × 1 | code-review, security-review, simplify, run | Bug fix |
| Feature | Opus high | Sonnet workers × 2 | code-review, simplify, run, artifact-design | Feature |
| Arena | Fable medium | Opus runners × 2 | code-review | none |
| Swarm lead | Opus medium | Haiku workers × 8 | simplify | none |
| Scribe | Sonnet medium | none | docx, pdf, deep-research | none |

Built-in classes are read-only. Duplicate one to edit it.

## Class imagery

Decided 2026-12-01. Every slot on a class has a picture. A model is a gun, the operator is a person, an MCP server is a piece of equipment, and a mounted skill is an attachment on the primary gun. The prototype that settled each choice was throwaway and is not in the repo.

- **Guns follow the model's family.** Opus is an assault rifle, Sonnet a bullpup carbine, Haiku a submachine gun, and Fable a marksman rifle. A model alias that names no family draws the Opus rifle with a dashed outline. Superseded on 2026-12-02 by the next bullet.
- **Each family's gun is a real firearm the user chose.** Decided 2026-12-02. Opus is an ACR-pattern rifle, the design Call of Duty: Modern Warfare III calls the MCW, Sonnet an AK-47, Haiku a Heckler & Koch UMP45, and Fable a CheyTac M200 Intervention bolt-action sniper rifle. Opus and Fable swapped guns on 2026-12-02, at the user's request. Each is a lifelike render based on the real gun's design: its outline, proportions, and parts. How those games present the guns, side on and clean, is strong inspiration. A model alias that names no family draws the M200 greyed out and dimmed.
- **A gun has ten part kinds, and a class mounts at most ten skills,** so every skill gets a part of its own. Each known skill names its own part, such as `code-review` the optic and `simplify` the suppressor. A skill whose part is taken, or that names none, takes its category's first free part, then the first free part of all. Over 3,000 random classes, this rule kept a skill on the same part 74% of the time, against 19% for giving out parts by mount number and 57% for categories alone (measured in the prototype).
- **An MCP server shows as one of four items for its slot,** picked by a hash of its name. Tactical has flash, smoke, stim, and sensor. Lethal has frag, C4, claymore, and drone. The sets share no item, so a class never shows the same item twice. A table of known servers was rejected as arbitrary and needing upkeep.
- **Melee is a knife** with the fallback model's name on the blade. A second gun in that slot reads like a third secondary.
- **The operator is the person from the pstack guide,** cropped from its `router.jpg`. pstack is MIT-licensed, copyright 2026 Lauren Tan, and the notice ships beside the crop.
- **The art is crude line-art SVG** in the theme's olive. Realistic renders, as Call of Duty has, were considered. The way to make parts line up is offline 3D renders, which needs gun models nobody has yet. Line art is the first version, and the drawing code keeps the anchors a later art pass would reuse. Superseded on 2026-12-02 by the next two bullets.
- **Pictures that stand alone become lifelike 2D renders.** Decided 2026-12-02. The eight equipment items, the knife, and an icon for each of the ten part kinds are images made once with Recraft V4.1 through Vercel AI Gateway, billed to the author's personal Vercel team. A bakeoff of FLUX 3, FLUX 3 Klein, GPT Image 2, and Recraft settled the service: only Recraft runs on the free tier, at $0.035 an image. What each image shows is the user's call, and they chose all 19 on 2026-12-02.
- **Guns are lifelike renders too, with add-on parts placed on them.** Decided 2026-12-02, after the line-art guns read as outlines and a $0 test put the bakeoff's optic, suppressor, and foregrip on its rifle. Each gun is one render of the bare gun, with no optic, muzzle device, foregrip, laser, sling, or bipod, laid into the gun's SVG as an `<image>`, so the anchors, callouts, preview, hot part, and laser beam keep working. Six part kinds are add-ons, each its own render placed at its anchor: optic, muzzle, underbarrel, laser, ammo, and perk. The other four are built into every gun: magazine, stock, barrel, and grip. A picture cannot swap them, so mounting one changes nothing on the gun, and focusing or previewing it outlines that region of the gun, traced by hand. In the test the optic looked fitted, but the suppressor and foregrip came out bronze and khaki on a blue-grey gun, so every prompt names one shared set of materials. Option B, a raster gun with markers for parts, was rejected because no part shows on the gun. Drawing an extended magazine over the gun's own was rejected because each gun's magazine has its own shape.

## Stack

Decided 2026-11-30.

- **Shell:** Electron. A standalone app.
- **Everything outside the view:** Effect v4 and TypeScript. This covers the class compiler, sessions, worktrees, IPC, ammo timers, and the combat record. The Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`) is a Node library, so it runs in the main process.
- **Screens:** React, with state held in reducers so each screen is a model, messages, and an update function.

Effect UI (`@effect/ui`, published 2026-11-26) was considered for the screens and set aside for now. It is a public preview, not yet on npm, with APIs still settling. No code outside the renderer may import React, so the screens can move to Effect UI later without touching the rest.

## Implementation

The technical plan, the types, and the PRs are in [IMPLEMENTATION.md](IMPLEMENTATION.md).

## Spike findings (2026-11-30)

The spike was removed when PR1 landed. Its script, `spike/spike.mjs`, and raw results, `spike/out/*.json`, are in git history at commit 6adb60e. SDK version 0.3.332, Claude Code 2.1.332. Every row is one run, so treat the numbers as single samples. The eleven runs cost about $0.68 in total.

| Question | Answer | Evidence |
| --- | --- | --- |
| Does `skills: [...]` filter what the model sees? | Yes | Skills listing fell from 6,376 tokens for 34 skills to 482 tokens for 1 (runs A, B) |
| Do plugin names such as `pstack:unslop` work? | Yes, as names. See the next row. | Run C3 |
| Can the model fire a pstack skill itself? | No. 58 of 59 pstack skills set `disable-model-invocation`. The Skill tool refused. | Run C2 replied "refused" |
| Can the app fire a pstack skill? | Yes, by sending `/pstack:unslop ...` as the prompt | Run C3 applied unslop rules 23, 27, and 31 by number |
| Is a model-fired skill visible in the stream? | Yes, as a `Skill` tool call with the skill name | Run C1 |
| Can tactical run freely while lethal asks? | Yes. `allowedTools: ['mcp__intel__*']` approved the read server. `canUseTool` fired only for the write server and named it. | Run D |
| Do turn and dollar limits stop a run? | Yes. `maxTurns` gives `error_max_turns`. `maxBudgetUsd` gives `error_max_budget_usd`. Both also throw from the iterator. | Runs E1, E2 |
| Does the SDK report cost? | Yes. `total_cost_usd` and a per-model breakdown on every result. | All runs |
| Can a squad role have its own model? | Yes. The lead ran on Sonnet and the worker on Haiku in one session. | Run F, `modelUsage` had both |
| Are subagent messages in the stream? | Not as assistant messages. The stream carries `task_started`, `task_summary`, and `task_notification` events. | Run F |
| Does a system prompt append hold a perk? | Yes | Run G ended its reply with the planted token |
| Can the app list models and effort levels? | Yes. `supportedModels()` returns each model, its effort levels, and whether it supports fast mode. | Run G |
| Can the app measure context? | Yes. `getContextUsage()` returns tokens per category, per MCP tool, and per skill. | Runs A, B |
| Does `settings: { fastMode: true }` turn fast mode on? | No. The state stayed `off`. I did not capture the reason field. | Run H. Unresolved. |
| What is the 1M context option? | The only beta is `context-1m-2025-08-07`, documented for Sonnet 4 and 4.5. Current models already report a 1M window. | Types, and run A reported `maxTokens` of 1,000,000 |

Three findings change the design. Finding 1 led to the decision in "Operator and attachments", which replaces the auto and manual split described here.

**1. pstack skills are fired by the host, not by the model.** A mount cannot mean "the model may reach for this" for 58 of your 100 installed skills. Only 34 are model-invocable. So attachments come in two kinds:

- Auto. The model fires it when the task fits. The `skills` filter governs these.
- Manual. The app fires it by sending the slash command. You trigger it from the composer, or a game mode step or a streak triggers it.

The filter is also not a sandbox. Poteto mode reads skill files by path, so it can use any pstack skill whether it is mounted or not.

**2. Context load does not vary by class.** A fresh session used about 41,000 tokens with all skills on, with one skill, and with none set. MCP tool schemas are deferred: 20,414 tokens deferred against 596 loaded. Filtering 34 skills to 1 saves about 5,900 tokens, 0.6 percent of the window. Drop context load as a headline number on the loadouts screen. Ammo is the real budget.

**3. Opening a workspace has a price.** A one-word reply cost $0.008 on Haiku, $0.25 on Sonnet, and $0.33 on Opus. I infer the cause is the cache write of the 41,000 token prefix on the first turn. Later turns should be cheaper, and I did not measure them. Arena and squad multiply this, so the deploy button should show an opening cost.

A later run settled the secondaries. With no override, pstack spawned a swarm worker on Opus medium from its global file (run I1). With one role line appended to the system prompt, the same prompt spawned it on Haiku low (run I2). A `PreToolUse` hook denied both spawns, which also shows hooks work from the host.

Still unproven:

- Why fast mode stayed off, and how a host opts in.
- Whether a manual skill fires when it is not in the `skills` list.
- Whether the `skills` filter improves skill selection. The token saving is too small to be the reason.
- Per-turn cost after the first turn.
