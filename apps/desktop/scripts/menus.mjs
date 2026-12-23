export function menus(page) {
  const press = (key) => page.keyboard.press(key)
  const screen = () => page.evaluate(() => document.querySelector('.mw2')?.dataset.screen ?? null)
  const focused = () => page.evaluate(() => document.querySelector('.mw2-row.focused')?.dataset.row ?? null)
  const rows = () => page.evaluate(() => [...document.querySelectorAll('.mw2-row')].map((e) => e.dataset.row))
  const notice = () => page.evaluate(() => document.querySelector('[data-notice]')?.textContent ?? '')
  const waitFor = (name, timeout = 30_000) => page.locator(`.mw2[data-screen="${name}"]`).waitFor({ timeout })

  async function focusRow(row) {
    const all = await rows()
    const target = all.indexOf(row)
    if (target < 0) throw new Error(`no row ${row} in ${all.join(', ')}`)
    for (let i = 0; i < 40 && (await focused()) !== row; i++) await press(all.indexOf(await focused()) < target ? 'ArrowDown' : 'ArrowUp')
  }

  async function chooseRepo(repo) {
    if ((await page.locator('[data-field="mode"] .mw2-mission-path').textContent().catch(() => null)) === repo) return
    await focusRow('mode')
    await press('Enter')
    await focusRow('new-dir')
    await press('Meta+a')
    await page.keyboard.type(repo)
    await press('Enter')
  }

  async function writeBriefing(text) {
    await focusRow('briefing')
    await press('Enter')
    await press('Meta+a')
    await page.keyboard.type(text)
    await press('Escape')
  }

  async function pickClass(classId, timeout = 60_000) {
    const until = Date.now() + timeout
    while ((await screen()) !== 'menu-deploy') {
      if (Date.now() > until) throw new Error(`DEPLOY did not open: ${await notice()}`)
      await press('Meta+Enter')
      if ((await screen()) !== 'menu-deploy') await page.waitForTimeout(250)
    }
    await focusRow(`class-${classId}`)
  }

  const nextWorkspace = async () => (await page.locator('[data-target] .mw2-branch').textContent()).toLowerCase().slice('loadout/'.length)

  async function openClasses(classId) {
    await focusRow('classes')
    await press('Enter')
    await page.locator('.mw2[data-screen="classes"] :is(.mw2-summary, [data-empty])').first().waitFor({ timeout: 30_000 })
    if (classId !== undefined) await focusRow(`class-${classId}`)
  }

  async function leaveMainMenu() {
    await page.waitForFunction(() => document.querySelector('.mw2[data-screen="menu-top"] .mw2-prompts')?.textContent.includes('ESC BACK'), null, { timeout: 30_000 })
    await press('Escape')
  }

  return { leaveMainMenu, press, screen, focused, rows, notice, waitFor, focusRow, chooseRepo, writeBriefing, pickClass, nextWorkspace, openClasses }
}
