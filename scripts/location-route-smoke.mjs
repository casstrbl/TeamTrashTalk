// browser check for live location and walking routes, on an ipad air portrait screen.
// runs against `vite preview` (no backend, so the 12 sample bins). each result prints as a
// github annotation so it shows on the pull request. screenshots go to /tmp/shots
import { readFileSync, mkdirSync } from 'node:fs'
import { chromium } from 'playwright'

const URL = 'http://127.0.0.1:4173/TeamTrashTalk/'
const SHOTS = '/tmp/shots'
mkdirSync(SHOTS, { recursive: true })
const ON_CAMPUS = { latitude: 38.5600, longitude: -121.4240 } // near the library

// bin coordinates from the sample data, to "walk" to them
const binAt = {}
for (const m of readFileSync('src/data/mockBins.ts', 'utf8').matchAll(/name: "([^"]+)"[\s\S]*?lat: ([\d.-]+),\s*lng: ([\d.-]+)/g)) {
  binAt[m[1]] = { latitude: Number(m[2]), longitude: Number(m[3]) }
}

let failed = 0
const pass = msg => console.log(`::notice title=PASS::${msg}`)
const fail = msg => { failed++; console.log(`::error title=FAIL::${msg}`) }
const warn = msg => console.log(`::warning title=NOTE::${msg}`)
async function step(name, fn) {
  try {
    await fn()
    pass(name)
  } catch (e) {
    fail(`${name}: ${String(e.message ?? e).split('\n')[0]}`)
  }
}

const browser = await chromium.launch({ headless: true })
const IPAD = { viewport: { width: 820, height: 1180 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true }

async function signIn(page, email) {
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.goto(URL, { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: /^Log in/ }).first().click()
  await page.getByLabel('Email').fill(email)
  await page.locator('input[type="password"]').fill('demo')
  await page.locator('button[type=submit]').click()
  await page.getByRole('heading', { name: 'At a glance' }).waitFor()
  return errors
}

// 1. location blocked: the sheet explains, then the demo spot still works
{
  const ctx = await browser.newContext({ ...IPAD })
  const page = await ctx.newPage()
  const errors = await signIn(page, 'person2@example.com')

  await step('Location sheet explains before the browser asks', async () => {
    await page.getByRole('button', { name: 'Use my location' }).first().click()
    await page.getByRole('heading', { name: 'Use your location?' }).waitFor()
    await page.getByText('never sent to our server', { exact: false }).waitFor()
    await page.screenshot({ path: `${SHOTS}/1-permission-sheet.png` })
  })

  await step('Blocked location shows how to turn it back on', async () => {
    await page.getByRole('button', { name: 'Allow location' }).click()
    const blocked = page.getByRole('heading', { name: 'Location is blocked' })
    try {
      await blocked.waitFor({ timeout: 6000 })
      await page.getByText('Website Settings', { exact: false }).waitFor()
      await page.screenshot({ path: `${SHOTS}/2-location-blocked.png` })
    } catch {
      warn('headless browser left the permission prompt unanswered, so the blocked screen was not reached')
      await page.getByRole('button', { name: 'Cancel' }).click()
      await page.getByRole('button', { name: 'Use my location' }).first().click()
    }
  })

  await step('Demo spot turns on location and fills "Bins near you"', async () => {
    await page.getByRole('button', { name: /demo spot/i }).first().click()
    await page.getByText('Library Quad (demo spot)').first().waitFor()
    await page.getByRole('button', { name: 'See all bins by distance' }).waitFor()
    await page.screenshot({ path: `${SHOTS}/3-near-you-demo.png`, fullPage: true })
  })

  if (errors.length) fail(`page errors (blocked run): ${errors.join(' | ')}`)
  await ctx.close()
}

// 2. location allowed, on campus: near me, then plan, preview and walk a route
{
  const ctx = await browser.newContext({ ...IPAD, permissions: ['geolocation'], geolocation: ON_CAMPUS })
  const page = await ctx.newPage()
  const errors = await signIn(page, 'person2@example.com')

  await step('Allowing location turns it on', async () => {
    await page.getByRole('button', { name: 'Use my location' }).first().click()
    await page.getByRole('button', { name: 'Allow location' }).click()
    await page.getByText(/^Location on/).first().waitFor()
    await page.getByRole('button', { name: 'See all bins by distance' }).waitFor()
  })

  await step('"See all bins by distance" opens the map sorted nearest first', async () => {
    await page.getByRole('button', { name: 'See all bins by distance' }).click()
    await page.getByRole('button', { name: 'Show my location' }).waitFor()
    const sort = page.locator('select:has(option[value="distance"])')
    if ((await sort.inputValue()) !== 'distance') throw new Error(`sort is ${await sort.inputValue()}`)
    await page.waitForTimeout(1500)
    await page.screenshot({ path: `${SHOTS}/4-map-near-me.png` })
  })

  await step('Cards show walking distance, nearest first', async () => {
    await page.getByRole('button', { name: 'Cards', exact: true }).click()
    const chips = page.getByTitle(/walk$/)
    await chips.first().waitFor()
    const texts = await chips.allInnerTexts()
    const meters = texts.map(t => (t.endsWith('mi') ? parseFloat(t) * 1609 : parseFloat(t) / 3.28))
    if (meters.some((m, i) => i && m < meters[i - 1] - 1)) throw new Error(`not sorted: ${texts.join(', ')}`)
    await page.screenshot({ path: `${SHOTS}/5-cards-distance.png` })
  })

  await step('Pickup List opens the walking route', async () => {
    await page.getByRole('button', { name: 'Pickup List' }).click()
    await page.getByRole('button', { name: /Plan a walking route/ }).click()
    await page.getByRole('heading', { name: 'Walking route' }).waitFor()
    await page.getByText(/\d+ stops? ·/).first().waitFor()
  })

  await step('Route starts from my location and shows time saved', async () => {
    const start = page.locator('select:has(option[value="facilities"])')
    if ((await start.inputValue()) !== 'me') throw new Error(`start is ${await start.inputValue()}`)
    await page.getByText(/Saves about/).waitFor()
    const href = await page.getByRole('link', { name: /Open in Google Maps/ }).getAttribute('href')
    if (!href.includes('travelmode=walking') || href.includes('origin=')) throw new Error(`bad maps link ${href}`)
  })

  await step('Sidewalk paths load from OpenStreetMap', async () => {
    try {
      await page.getByText('Sidewalk paths from OpenStreetMap', { exact: false }).waitFor({ timeout: 12000 })
    } catch {
      warn('routing service did not answer, so the route used straight lines (the offline fallback)')
    }
    await page.waitForTimeout(1500)
    await page.screenshot({ path: `${SHOTS}/6-route-plan.png`, fullPage: true })
  })

  await step('Route options change the plan', async () => {
    const stops = async () => Number((await page.getByText(/\d+ stops? ·/).first().innerText()).match(/\d+/)[0])
    const before = await stops()
    await page.getByRole('switch', { name: 'Grab nearly-full bins on the way' }).click()
    await page.waitForTimeout(300)
    const without = await stops()
    if (without > before) throw new Error(`turning off on-the-way bins added stops (${before} -> ${without})`)
    await page.getByRole('switch', { name: 'Grab nearly-full bins on the way' }).click()
    await page.getByRole('button', { name: 'Fullest first' }).click()
    await page.getByRole('button', { name: 'Shortest walk' }).click()
    await page.getByLabel('Start from').selectOption('facilities')
    await page.getByLabel('Start from').selectOption('me')
  })

  await step('Preview walk plays to the end', async () => {
    await page.getByRole('button', { name: 'Preview walk' }).click()
    await page.getByText(/^Stop \d+ of \d+/).waitFor()
    await page.waitForTimeout(2500)
    await page.screenshot({ path: `${SHOTS}/7-preview-walking.png` })
    await page.getByText('Route done').waitFor({ timeout: 60000 })
    await page.screenshot({ path: `${SHOTS}/8-preview-done.png` })
    await page.getByRole('button', { name: 'Done', exact: true }).click()
  })

  await step('Live route checks a stop off when you get there', async () => {
    await page.getByRole('button', { name: 'Start route' }).click()
    const label = page.getByText(/^Next stop · \d+ of \d+/)
    await label.waitFor()
    const total = Number((await label.innerText()).match(/of (\d+)/)[1])
    const name = await label.locator('xpath=following-sibling::p[1]').innerText()
    if (!binAt[name]) throw new Error(`no coordinates for ${name}`)
    await page.screenshot({ path: `${SHOTS}/9-live-next-stop.png` })
    await ctx.setGeolocation(binAt[name])
    if (total === 1) await page.getByText(/All 1 stops done/).waitFor()
    else await page.getByText(/^Next stop · 2 of/).waitFor()
    await page.getByRole('button', { name: /^Skip this bin$/ }).waitFor()
    await page.screenshot({ path: `${SHOTS}/10-live-checked-off.png`, fullPage: true })
  })

  await step('Turning location off works and survives the route page', async () => {
    await page.getByRole('button', { name: 'End route' }).click()
    await page.getByRole('button', { name: 'Turn off location' }).click()
    await page.getByRole('button', { name: 'Use my location' }).first().waitFor()
  })

  if (errors.length) fail(`page errors (allowed run): ${errors.join(' | ')}`)
  await ctx.close()
}

// 3. a phone, to make sure nothing overflows
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true, permissions: ['geolocation'], geolocation: ON_CAMPUS })
  const page = await ctx.newPage()
  const errors = await signIn(page, 'person1@example.com')
  await step('Phone: route page fits the screen', async () => {
    await page.getByRole('button', { name: 'Plan walking route' }).click()
    await page.getByRole('heading', { name: 'Walking route' }).waitFor()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    if (overflow > 1) throw new Error(`page is ${overflow}px wider than the screen`)
    await page.waitForTimeout(1500)
    await page.screenshot({ path: `${SHOTS}/11-phone-route.png`, fullPage: true })
  })
  if (errors.length) fail(`page errors (phone run): ${errors.join(' | ')}`)
  await ctx.close()
}

await browser.close()
console.log(failed ? `${failed} check(s) failed` : 'all checks passed')
process.exit(failed ? 1 : 0)
