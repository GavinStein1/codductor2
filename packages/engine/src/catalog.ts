import { query, type Options, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { Catalog as CatalogData, catalogFromSession, SessionCatalogSource } from '@loadout/core/schema'
import { Context, Effect, Layer, Schema } from 'effect'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeAtomic } from './store.js'

/**
 * Where Claude Code's binary is, when the SDK cannot find it. Inside a packaged Electron app the SDK resolves it
 * inside app.asar, an archive that spawn cannot enter, so the app passes the unpacked copy.
 */
export type ClaudeBinary = Pick<Options, 'pathToClaudeCodeExecutable'>

export class CatalogUnavailable extends Schema.TaggedError<CatalogUnavailable>()('CatalogUnavailable', {
  message: Schema.String,
}) {}

export class Catalog extends Context.Service<
  Catalog,
  {
    /** Reads models, skills, and MCP servers from a session opened in `cwd`, and caches them. Sends no message, so it costs nothing. */
    readonly refresh: (cwd: string) => Effect.Effect<CatalogData, CatalogUnavailable>
    /** The last refreshed catalog, or undefined before the first refresh. */
    readonly cached: () => Effect.Effect<CatalogData | undefined>
  }
>()('loadout/Catalog') {
  /** Cached at `<root>/catalog.json`. */
  static layer = (root: string, binary: ClaudeBinary = {}) =>
    Layer.sync(Catalog, () => make(join(root, 'catalog.json'), (cwd) => readSession(cwd, binary)))
  /** Caches under `root` like the live layer, but every refresh reads `source` instead of opening a session. */
  static layerTest = (root: string, source: SessionCatalogSource) =>
    Layer.sync(Catalog, () => make(join(root, 'catalog.json'), async () => source))
}

const decodeSource = Schema.decodeUnknownSync(Schema.fromJsonString(SessionCatalogSource))

function make(file: string, read: (cwd: string) => Promise<SessionCatalogSource>) {
  return Catalog.of({
    refresh: (cwd) =>
      Effect.tryPromise({
        try: () => read(cwd),
        catch: (e) => new CatalogUnavailable({ message: String(e) }),
      }).pipe(
        Effect.tap((source) =>
          Effect.sync(() => {
            mkdirSync(join(file, '..'), { recursive: true })
            writeAtomic(file, JSON.stringify(source))
          }),
        ),
        Effect.map(catalogFromSession),
      ),
    cached: () => Effect.sync(() => (existsSync(file) ? catalogFromSession(decodeSource(readFileSync(file, 'utf8'))) : undefined)),
  })
}

/** A session whose prompt never yields answers the catalog questions without a turn. Settled in PR1, open question 2. */
async function readSession(cwd: string, binary: ClaudeBinary): Promise<SessionCatalogSource> {
  let end!: () => void
  const ended = new Promise<void>((resolve) => (end = resolve))
  async function* idle(): AsyncGenerator<SDKUserMessage> {
    await ended
  }
  const q = query({ prompt: idle(), options: { ...binary, cwd, settingSources: ['user', 'project'] } })
  try {
    const init = await q.initializationResult()
    const [mcp, context] = await Promise.all([q.mcpServerStatus(), q.getContextUsage({ detail: 'summary' })])
    return Schema.decodeUnknownSync(SessionCatalogSource)({
      models: init.models,
      commands: init.commands,
      skillListing: context.skills?.skillFrontmatter ?? [],
      mcpServers: mcp,
    })
  } finally {
    end()
    q.close()
  }
}
