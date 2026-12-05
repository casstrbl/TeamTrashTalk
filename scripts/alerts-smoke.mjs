// browser check for alerts and alert settings, against `vite preview` with no backend (the 12
// sample bins never change, so every count is exact). results print as github annotations
import { chromium } from 'playwright'

const URL = 'http://127.0.0.1:4173/TeamTrashTalk/'
let failed = 0
const pass = msg => console.log(`::notice title=PASS::${msg}`)
const fail = msg => { failed++; console.log(`::error title=FAIL::${msg}`) }
async function step(name, fn) {
  try {
    await fn()
    pass(name)
  } catch (e) {
    fail(`${name}: ${String(e.message ?? e).split('\n')[0]}`)
  }
}

const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({ viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true })
const errors = []
page.on('pageerror', e => errors.push(e.message))

await page.goto(URL, { waitUntil: 'domcontentloaded' })
await page.getByRole('button', { name: /^Log in/ }).first().click()
await page.getByLabel('Email').fill('person1@example.com')
await page.locator('input[type="password"]').fill('demo')
await page.locator('button[type=submit]').click()
await page.getByRole('heading', { name: 'At a glance' }).waitFor()

const bell = async () => Number((await page.getByRole('button', { name: /^Alerts, \d+ active/ }).getAttribute('aria-label')).match(/\d+/)[0])
const fillRow = () => page.getByText(/right now$/).first()
const fillCount = async () => {
  const t = await fillRow().innerText()
  const m = t.match(/(\d+)/)
  return m ? Number(m[1]) : 0
}
const fillSwitch = () => page.getByRole('switch', { name: 'Bin is getting full' })
async function bellIs(n) {
  await page.getByRole('button', { name: `Alerts, ${n} active` }).waitFor({ timeout: 4000 })
}

let total = 0
let fill = 0
await step('Settings shows what each alert switch is catching right now', async () => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('heading', { name: /alerts & notifications/i }).waitFor()
  total = await bell()
  fill = await fillCount()
  if (total === 0 || fill === 0) throw new Error(`expected sample alerts, bell ${total}, fill ${fill}`)
})

await step('Turning fill alerts off drops the bell count by exactly that many', async () => {
  await fillSwitch().click()
  await bellIs(total - fill)
  await page.getByText(`Off, would show ${fill} right now`).waitFor()
})

await step('Turning fill alerts back on brings them back', async () => {
  await fillSwitch().click()
  await bellIs(total)
})

await step('Changing the fill level updates the count and the bell together', async () => {
  await page.getByRole('button', { name: 'Raise full alert level' }).click()
  await page.getByRole('button', { name: 'Raise full alert level' }).click()
  await page.waitForTimeout(200)
  const higher = await fillCount()
  if (higher > fill) throw new Error(`raising the level added alerts (${fill} -> ${higher})`)
  await bellIs(total - fill + higher)
  await page.getByRole('button', { name: 'Lower full alert level' }).click()
  await page.getByRole('button', { name: 'Lower full alert level' }).click()
  await bellIs(total)
})

await step('Clear all empties the bell', async () => {
  await page.getByRole('button', { name: /^Alerts, \d+ active/ }).click()
  await page.getByRole('button', { name: 'Clear all' }).click()
  await bellIs(0)
})

await step('After Clear all, turning a switch off and on shows those alerts again (the bug)', async () => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await fillSwitch().click()
  await bellIs(0)
  await fillSwitch().click()
  await bellIs(fill)
})

await step('Settings are saved per person and survive a reload', async () => {
  await fillSwitch().click()
  await bellIs(0)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByRole('heading', { name: 'At a glance' }).waitFor()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  if ((await fillSwitch().getAttribute('aria-checked')) !== 'false') throw new Error('fill switch came back on')
  await page.getByRole('button', { name: 'Reset', exact: true }).click()
  if ((await fillSwitch().getAttribute('aria-checked')) !== 'true') throw new Error('reset did not turn it back on')
})

if (errors.length) fail(`page errors: ${errors.join(' | ')}`)
await browser.close()
console.log(failed ? `${failed} alert check(s) failed` : 'all alert checks passed')
process.exit(failed ? 1 : 0)
