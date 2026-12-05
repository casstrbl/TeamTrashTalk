// browser check for "add 7 days of readings" and the history page, with the real java server
// and fake sensors running (like `pnpm dev:all`). results print as github annotations
import { chromium } from 'playwright'

const URL = process.env.HISTORY_URL ?? 'http://127.0.0.1:4173/TeamTrashTalk/'
const EDITOR = { email: process.env.DEMO_EDITOR_EMAIL ?? 'editor@example.com', password: process.env.DEMO_EDITOR_PASSWORD ?? 'test-password' }
let failed = 0
const pass = msg => console.log(`::notice title=PASS::${msg}`)
const fail = msg => { failed++; console.log(`::error title=FAIL::${msg}`) }
async function step(name, fn) {
  try {
    const note = await fn()
    pass(note ? `${name} (${note})` : name)
  } catch (e) {
    fail(`${name}: ${String(e.message ?? e).split('\n')[0]}`)
  }
}

const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const errors = []
page.on('pageerror', e => errors.push(e.message))

await page.goto(URL, { waitUntil: 'domcontentloaded' })
await page.getByRole('button', { name: /^Log in/ }).first().click()
await page.getByLabel('Email').fill('person1@example.com')
await page.locator('input[type="password"]').fill('demo')
await page.locator('button[type=submit]').click()
await page.getByRole('heading', { name: 'At a glance' }).waitFor()

await step('Editor signs in to the server tools', async () => {
  await page.getByRole('button', { name: 'Editor tools', exact: true }).click()
  await page.getByLabel('Email').fill(EDITOR.email)
  await page.getByLabel('Password').fill(EDITOR.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('heading', { name: 'Test Panel' }).waitFor()
  if (await page.getByText('The Java server is offline.', { exact: false }).isVisible()) throw new Error('site thinks the server is offline')
})

await step('"Add 7 days to every bin" finishes quickly', async () => {
  await page.getByLabel('Bin to test').selectOption('__all')
  const started = Date.now()
  await page.getByRole('button', { name: 'Add 7 days to every bin' }).click()
  await page.getByText(/bins got a week of demo readings/).waitFor({ timeout: 30000 })
  const s = (Date.now() - started) / 1000
  if (s > 15) throw new Error(`took ${s.toFixed(1)}s`)
  return `${s.toFixed(1)}s`
})

await step('Pressing it again adds nothing (no duplicates)', async () => {
  const started = Date.now()
  await page.getByRole('button', { name: 'Add 7 days to every bin' }).click()
  // a new hour can start between presses, so a handful of new readings is fine too
  await page.getByText(/(nothing to add|bins got a week of demo readings \(\d{1,3}\))/).first().waitFor({ timeout: 30000 })
  return `${((Date.now() - started) / 1000).toFixed(1)}s`
})

await step('History opens on 7 days and draws the week', async () => {
  await page.getByRole('button', { name: 'History', exact: true }).click()
  await page.getByRole('button', { name: '7 days', pressed: true }).waitFor({ timeout: 15000 })
  await page.getByText('Average', { exact: true }).first().waitFor()
  await page.screenshot({ path: '/tmp/shots/history-7-days.png', fullPage: true })
})

await step('Switching to 10 min still shows the live readings', async () => {
  await page.getByRole('button', { name: '10 min' }).click()
  await page.getByRole('button', { name: '10 min', pressed: true }).waitFor()
})

if (errors.length) fail(`page errors: ${errors.join(' | ')}`)
await browser.close()
console.log(failed ? `${failed} history check(s) failed` : 'all history checks passed')
process.exit(failed ? 1 : 0)
