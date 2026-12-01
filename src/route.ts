import type { LatLng } from './geo'
import { walkMeters } from './geo'

// orders the bins on a walking route. it's the classic "visit every stop once, shortest walk"
// puzzle: start with nearest-first, then keep flipping any stretch of the route that makes it
// shorter (2-opt) until nothing helps. fast enough for a whole zone on an ipad, and offline

// length of start -> stops (-> start), in estimated walking meters
export function routeMeters(start: LatLng, stops: LatLng[], roundTrip: boolean) {
  let total = 0
  let prev = start
  for (const s of stops) {
    total += walkMeters(prev, s)
    prev = s
  }
  if (roundTrip && stops.length) total += walkMeters(prev, start)
  return total
}

// always walk to the closest stop not visited yet
function nearestFirst<T extends LatLng>(start: LatLng, stops: T[]): T[] {
  const left = [...stops]
  const out: T[] = []
  let at: LatLng = start
  while (left.length) {
    let best = 0
    for (let i = 1; i < left.length; i++) if (walkMeters(at, left[i]) < walkMeters(at, left[best])) best = i
    at = left[best]
    out.push(left.splice(best, 1)[0])
  }
  return out
}

// flip stretches of the route while that makes it shorter. the start never moves
function untangle<T extends LatLng>(start: LatLng, stops: T[], roundTrip: boolean): T[] {
  const r = [...stops]
  const n = r.length
  if (n < 3) return r
  const at = (i: number): LatLng => (i < 0 ? start : i >= n ? start : r[i])
  const d = walkMeters
  for (let pass = 0, improved = true; improved && pass < 60; pass++) {
    improved = false
    for (let i = 0; i < n - 1; i++) {
      for (let k = i + 1; k < n; k++) {
        // reversing r[i..k]: edges (i-1, i) and (k, k+1) become (i-1, k) and (i, k+1)
        const hasNext = k + 1 < n || roundTrip
        const before = d(at(i - 1), r[i]) + (hasNext ? d(r[k], at(k + 1)) : 0)
        const after = d(at(i - 1), r[k]) + (hasNext ? d(r[i], at(k + 1)) : 0)
        if (after < before - 0.01) {
          r.splice(i, k - i + 1, ...r.slice(i, k + 1).reverse())
          improved = true
        }
      }
    }
  }
  return r
}

// pick up short runs of 1 to 3 stops and drop them wherever they fit best (or-opt).
// catches the detours that flipping alone can't fix
function relocate<T extends LatLng>(start: LatLng, stops: T[], roundTrip: boolean): T[] {
  let r = [...stops]
  let best = routeMeters(start, r, roundTrip)
  for (let pass = 0, improved = true; improved && pass < 30; pass++) {
    improved = false
    for (let len = 1; len <= 3; len++) {
      for (let i = 0; i + len <= r.length; i++) {
        const run = r.slice(i, i + len)
        const rest = [...r.slice(0, i), ...r.slice(i + len)]
        for (let j = 0; j <= rest.length; j++) {
          if (j === i) continue
          for (const piece of [run, [...run].reverse()]) {
            const cand = [...rest.slice(0, j), ...piece, ...rest.slice(j)]
            const m = routeMeters(start, cand, roundTrip)
            if (m < best - 0.01) {
              r = cand
              best = m
              improved = true
            }
          }
        }
      }
    }
  }
  return r
}

export type RouteOrder = 'shortest' | 'fullest'

export function orderStops<T extends LatLng>(start: LatLng, stops: T[], opts: {
  roundTrip: boolean
  order: RouteOrder
  fill: (s: T) => number
}): T[] {
  // fullest first: the bins most likely to overflow get emptied soonest, at the cost of more walking
  if (opts.order === 'fullest') return [...stops].sort((a, b) => opts.fill(b) - opts.fill(a))
  if (stops.length < 3) return untangle(start, nearestFirst(start, stops), opts.roundTrip)
  // try a few different first stops and keep the shortest result. small routes get the full
  // polish; a whole-zone loop (the "check every bin" comparison) just gets flipped
  const tries = stops.length <= 25 ? Math.min(stops.length, 8) : 1
  const firsts = [...stops].sort((a, b) => walkMeters(start, a) - walkMeters(start, b)).slice(0, tries)
  let best: T[] = []
  let bestM = Infinity
  for (const first of firsts) {
    let r = [first, ...nearestFirst(first, stops.filter(s => s !== first))]
    r = untangle(start, r, opts.roundTrip)
    if (stops.length <= 25) r = untangle(start, relocate(start, r, opts.roundTrip), opts.roundTrip)
    const m = routeMeters(start, r, opts.roundTrip)
    if (m < bestM) {
      best = r
      bestM = m
    }
  }
  return best
}

// nearly-full bins that are right on the way get added, if each costs at most `maxDetour`
// extra meters. emptying them now saves a whole trip back later
export function addOnTheWay<T extends LatLng>(start: LatLng, route: T[], extras: T[], opts: {
  roundTrip: boolean
  maxDetour: number
  fill: (s: T) => number
}): { route: T[]; added: T[] } {
  if (route.length === 0) return { route, added: [] }
  const r = [...route]
  const added: T[] = []
  for (const x of [...extras].sort((a, b) => opts.fill(b) - opts.fill(a))) {
    let bestCost = Infinity
    let bestAt = -1
    for (let i = 0; i <= r.length; i++) {
      const prev = i === 0 ? start : r[i - 1]
      const next = i < r.length ? r[i] : opts.roundTrip ? start : null
      const cost = next
        ? walkMeters(prev, x) + walkMeters(x, next) - walkMeters(prev, next)
        : walkMeters(prev, x)
      if (cost < bestCost) {
        bestCost = cost
        bestAt = i
      }
    }
    if (bestCost <= opts.maxDetour) {
      r.splice(bestAt, 0, x)
      added.push(x)
    }
  }
  return { route: r, added }
}

// real walking paths along campus sidewalks, from openstreetmap's free foot-routing service.
// only bin and campus-landmark coordinates are ever sent, never the person's own location.
// null when offline or the service is down: the page then draws straight lines instead
const OSM_FOOT = 'https://routing.openstreetmap.de/routed-foot/route/v1/foot/'
const pathCache = new Map<string, { legs: LatLng[][]; meters: number[] }>()

export async function fetchWalkingLegs(points: LatLng[], signal?: AbortSignal) {
  if (points.length < 2) return null
  const coords = points.map(p => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';')
  const hit = pathCache.get(coords)
  if (hit) return hit
  try {
    const res = await fetch(`${OSM_FOOT}${coords}?overview=false&steps=true&geometries=geojson`, { signal })
    if (!res.ok) return null
    const data = await res.json()
    const legs = data?.routes?.[0]?.legs
    if (data?.code !== 'Ok' || !Array.isArray(legs) || legs.length !== points.length - 1) return null
    const out = {
      legs: legs.map((leg: { steps: { geometry: { coordinates: [number, number][] } }[] }, i: number) => {
        const line: LatLng[] = [points[i]]
        for (const step of leg.steps) for (const [lng, lat] of step.geometry.coordinates) line.push({ lat, lng })
        line.push(points[i + 1])
        return line
      }),
      meters: legs.map((leg: { distance: number }) => leg.distance),
    }
    pathCache.set(coords, out)
    return out
  } catch {
    return null
  }
}
