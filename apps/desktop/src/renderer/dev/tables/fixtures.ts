// Replies for the table break page. `demo` is the kind data the table was designed against. `worst` is what a real
// session can send: every value is one a model plausibly writes into a table, and the failures are spread across rows.
import operator from '../../art/operator-poteto.webp'
import claymore from '../../art/renders/claymore.webp'

const lines = (...l: ReadonlyArray<string>) => l.join('\n')

export const demo = lines(
  'Here is how the three options compare.',
  '',
  '| Option | Cost | Risk |',
  '| --- | ---: | :---: |',
  '| Keep the current parser | 0 days | Low |',
  '| Swap in `remark-gfm` | 2 days | Medium |',
  '| Write our own | 10 days | High |',
  '',
  'A wider one, with long cells and code.',
  '',
  '| File | Symbol | What it does | Called from | Notes |',
  '| --- | --- | --- | --- | --- |',
  '| `apps/desktop/src/renderer/rows.tsx` | `Markdown` | Renders an assistant row through react-markdown with the GFM plugin | `AssistantRow` | Re-renders only when its text changes, so a streaming row does not redraw the rows above it |',
  '| `apps/desktop/src/renderer/chatReducer.ts` | `withoutOperator` | Strips the operator slash command from the first message | `UserRow` | none |',
  '| `packages/engine/src/store.ts` | `appendRow` | Persists a row | `handlers.ts` | `a_very_long_unbreakable_identifier_that_cannot_wrap_anywhere_at_all_in_the_cell` |',
  '',
  'Text after the tables.',
)

export const worst = lines(
  // Headers: a long one over short numbers, an identifier, and units whose case carries meaning.
  'Load test, one row per endpoint.',
  '',
  '| Endpoint | Requests per second at the 99th percentile | `p99LatencyMs` | Size (kB) | mW |',
  '| --- | ---: | ---: | ---: | ---: |',
  '| `/v1/sessions` | 1284 | 42.5 | 0.1 | 5 |',
  '| `/v1/workspaces/{workspaceId}/checkpoints` | 1000000 | -3 | 12345678.9 | 142 |',
  '| `/` | 0 | NaN | 1 | null |',
  '',
  // People, unbreakable strings, missing cells, a line break, escaping, and three scripts.
  'Review sign-off.',
  '',
  '| Reviewer | Email | Role | Verdict | Comment |',
  '| --- | --- | --- | :---: | --- |',
  '| Aleksandra Wiśniewska-Kowalczyk | bartholomew.fitzgerald@northwind-industries-holdings.example.com | Senior Product Design Engineer, Platform Infrastructure | ✅ | Approve. |',
  '| Jo | a@b.test | | ❌ | Blocks on the migration, see https://example.com/workspaces/acme/projects/q3-launch/docs/9f8e7d6c5b4a?tab=comments&filter=unresolved |',
  '| Đặng Thị Ngọc Hân | first.last+billing-notifications@example.com | Benachrichtigungseinstellungen | ⚠️ | Line one<br>Line two |',
  '| نور الهدى عبد الرحمن | | | | يجب أن تُحاذى هذه الخلية إلى اليمين لأن النص عربي |',
  '| 👩🏽‍💻 Priya | ops@sub.department.region.example.test | | ✅ | `<script>alert(1)</script>` &amp; **bold** and a \\| pipe |',
  '',
  // Twelve columns, with a text column whose cells are all under the long-cell floor.
  'Test matrix.',
  '',
  '| Package | What changed | node 18 | node 20 | node 22 | node 24 | bun | deno | macOS | Linux | Windows | Coverage |',
  '| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | ---: |',
  '| `@loadout/core` | Brands every id at the boundary | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ | ✅ | ✅ | 98.2% |',
  '| `@loadout/engine` | Stores rows in SQLite | ❌ | ✅ | ✅ | ✅ | ⚠️ | ❌ | ✅ | ✅ | ⚠️ | 91% |',
  '| `@loadout/desktop` | Draws tables in a panel | ❌ | ❌ | ✅ | ✅ | ❌ | ❌ | ✅ | ⚠️ | ⚠️ | 7.25% |',
  '',
  // The demo's wide table as a Chinese-speaking user gets it. CJK text can break between any two characters.
  '同一张表，中文版。',
  '',
  '| 文件 | 符号 | 作用 | 调用方 | 备注 |',
  '| --- | --- | --- | --- | --- |',
  '| `apps/desktop/src/renderer/rows.tsx` | `Markdown` | 渲染助手消息里的每一行文字 | `AssistantRow` | 只有文本变化时才会重新渲染 |',
  '| `apps/desktop/src/renderer/chatReducer.ts` | `withoutOperator` | 去掉第一条消息里的指令 | `UserRow` | 无 |',
  '| `packages/engine/src/store.ts` | `appendRow` | 保存一行 | `handlers.ts` | `a_very_long_unbreakable_identifier_that_cannot_wrap_anywhere_at_all_in_the_cell` |',
  '',
  // Screenshots in cells, one of them missing, beside a column that does not wrap.
  'Before and after.',
  '',
  '| Screen | Before | After | Path |',
  '| --- | --- | --- | --- |',
  `| Operator | ![before](${operator}) | ![after](${claymore}) | \`apps/desktop/src/renderer/art/operator-poteto.webp\` |`,
  '| Gunsmith | ![before](/dev/tables/missing-screenshot.png) | not captured | `apps/desktop/src/renderer/gunsmith/Gunsmith.tsx` |',
  '',
  // A table inside a list item, and two tables with nothing between them.
  'Steps.',
  '',
  '1. Check the limits.',
  '',
  '   | Limit | Value |',
  '   | --- | ---: |',
  '   | Turns | 40 |',
  '   | Dollars | 12345678.9 |',
  '',
  '2. Compare the two runs.',
  '',
  '| Run | Passed |',
  '| --- | ---: |',
  '| A | 213 |',
  '',
  '| Run | Passed |',
  '| --- | ---: |',
  '| B | 0 |',
  '',
  'Text after the tables.',
)

/** A table with a header and no rows, and one whose only row is blank. */
export const empty = lines(
  'No files matched.',
  '',
  '| File | Reason |',
  '| --- | --- |',
  '',
  'Nothing to report.',
  '',
  '| File | Reason |',
  '| --- | --- |',
  '| | |',
  '',
  'Text after the tables.',
)

/** One column and one row of one character, then one row of two columns. */
export const one = lines(
  'The count.',
  '',
  '| N |',
  '| ---: |',
  '| 1 |',
  '',
  'The only failure.',
  '',
  '| Test | Result |',
  '| --- | --- |',
  '| `chatReducer.test.ts` | 1 failed |',
  '',
  'Text after the tables.',
)

const statuses = ['passed', 'passed', 'passed', 'failed', 'skipped']

/** Every test of a large suite, which is what "list them all" gets. */
export const thousand = lines(
  'All 1,000 tests.',
  '',
  '| # | Test | Duration | Status |',
  '| ---: | --- | ---: | :---: |',
  ...Array.from({ length: 1000 }, (_, i) => `| ${i + 1} | \`src/renderer/suite${Math.floor(i / 40)}/case${i}.test.ts\` | ${((i * 37) % 4000) / 10} ms | ${statuses[i % statuses.length]} |`),
  '',
  'Text after the table.',
)
