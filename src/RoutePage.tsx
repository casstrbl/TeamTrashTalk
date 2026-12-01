import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { divIcon, latLngBounds } from 'leaflet'
import type { LatLngTuple } from 'leaflet'
import { MapContainer, Marker, Polyline, useMap } from 'react-leaflet'
import { BaseMap, CampusFog, MAP_LIMIT, MAX_ZOOM } from './campusMap'
import { UserLocationLayer, LocationPill } from './LocationUI'
import type { LiveLocation, UserLocation } from './useLiveLocation'
import { isOffCampus } from './useLiveLocation'
import type { LatLng } from './geo'
import { fmtDistance, fmtMinutes, lineMeters, metersBetween, pointAlong, walkMeters, walkMinutes } from './geo'
import { addOnTheWay, fetchWalkingLegs, orderStops, routeMeters } from './route'
import type { RouteOrder } from './route'

// walking route: the bins in a zone that need emptying, in the order that walks the least.
// replaces the old fixed loop past every bin, which is the whole point of the project.
// preview it as a sped-up walk, or follow it live: stops tick off when you reach them (or when
// the sensor sees the bin emptied), so nobody taps an "emptied" button

type Stream = 'Landfill' | 'Recycling' | 'Compost'

// just what this page needs from a tribin, so it doesn't depend on App's types
export interface RouteBin {
  id: string
  name: string
  zone: string
  location: string
  lat: number
  lng: number
  compartments: { label: Stream; fill: number }[]
  sensorStatus: 'online' | 'offline'
}

const CRITICAL_AT = 80
const NEARLY_AT = 50 // yellow band starts here
const EMPTY_MIN = 3 // minutes to empty a tribin's full bags
const CHECK_MIN = 1 // minutes to stop and look at a bin that turns out fine
const ON_THE_WAY_M = 75 // a nearly-full bin joins the route if it adds this much walking or less (~1 min)

// places a shift might start from
const START_SPOTS = [
  { id: 'facilities', label: 'Facilities Management', lat: 38.5635094, lng: -121.4296973 },
  { id: 'library', label: 'Sac State Library', lat: 38.5596089, lng: -121.4236637 },
  { id: 'union', label: 'University Union', lat: 38.5596412, lng: -121.4223277 },
]

const TEAL = '#1B5B65'
const OLIVE = '#798F53'
const PINE = '#0F2E23'
const PIN_SHADOW = '0 0 0 1px rgb(0 0 0 / .18), 0 2px 5px rgb(0 0 0 / .4)'

function fullest(bin: RouteBin) {
  return Math.max(0, ...bin.compartments.map(c => c.fill))
}
function fullestStream(bin: RouteBin) {
  return bin.compartments.reduce((a, b) => (b.fill > a.fill ? b : a), bin.compartments[0] ?? { label: 'Landfill' as Stream, fill: 0 })
}
function fillHex(fill: number) {
  if (fill >= CRITICAL_AT) return '#B4463F'
  if (fill >= NEARLY_AT) return '#D4A13A'
  return '#4E8B5F'
}

function Svg({ d, size = 18 }: { d: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
      <path d={d} />
    </svg>
  )
}
const ARROW_LEFT = 'M5 12l14 0M5 12l6 6M5 12l6 -6'
const PLAY = 'M7 4v16l13 -8z'
const PAUSE = 'M6 5h4v14h-4zM14 5h4v14h-4z'
const WALK = 'M12 4a1 1 0 1 0 2 0a1 1 0 1 0 -2 0M7 21l3 -4M16 21l-2 -4l-3 -3l1 -6M6 12l2 -3l4 -1l3 3l3 1'
const NAV = 'M12 2l7 19l-7 -4l-7 4z'
const CHECK = 'M5 12l5 5l10 -10'
const EXTERNAL = 'M12 6h-6a2 2 0 0 0 -2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2 -2v-6M11 13l9 -9M15 4h5v5'
const SPARK = 'M12 3l1.9 5.8a2 2 0 0 0 1.3 1.3l5.8 1.9l-5.8 1.9a2 2 0 0 0 -1.3 1.3l-1.9 5.8l-1.9 -5.8a2 2 0 0 0 -1.3 -1.3l-5.8 -1.9l5.8 -1.9a2 2 0 0 0 1.3 -1.3z'

interface Start extends LatLng {
  id: string
  label: string
  private: boolean // the person's own location: never sent anywhere
}

// one planned route, frozen while it's being walked or previewed
interface Plan {
  key: string
  start: Start
  stops: RouteBin[]
  onTheWay: string[] // ids of nearly-full bins picked up along the way
  roundTrip: boolean
  legs: LatLng[][] // start -> stop 1, stop 1 -> stop 2, ... (-> start)
  legMeters: number[]
  straight: boolean[] // legs drawn as straight lines (no sidewalk path known)
  skipped: number // bins in the zone the route doesn't need to visit
  baselineMin: number // minutes to check every bin in the zone, the old way
  estimateMin: number // this route's minutes, estimated the same way as the baseline
}

type DoneHow = 'visited' | 'sensor' | 'skipped' | 'sim'

export default function RoutePage({ bins, zones, initialZone, threshold, location, onAskLocation, onBack }: {
  bins: RouteBin[] // the bins this person can see
  zones: string[]
  initialZone: string // 'All' or a zone
  threshold: number // the person's alert level: bins at or over it need emptying
  location: LiveLocation
  onAskLocation: () => void
  onBack: () => void
}) {
  const pos = location.status === 'on' ? location.position : null
  const [zone, setZone] = useState(() => (initialZone === 'All' || zones.includes(initialZone) ? initialZone : zones[0] ?? 'All'))
  const [startId, setStartId] = useState(() => (pos ? 'me' : 'facilities'))
  const [order, setOrder] = useState<RouteOrder>('shortest')
  const [onTheWayOn, setOnTheWayOn] = useState(true)
  const [roundTrip, setRoundTrip] = useState(false)
  const [mode, setMode] = useState<'plan' | 'preview' | 'go'>('plan')
  const [active, setActive] = useState<Plan | null>(null)
  const [done, setDone] = useState<Record<string, DoneHow>>({})
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [routed, setRouted] = useState<{ key: string; legs: LatLng[][]; meters: number[] } | null>(null)

  // "my location" needs location on; if it goes off, fall back to a campus spot
  useEffect(() => {
    if (startId === 'me' && !pos && mode === 'plan') setStartId('facilities')
  }, [startId, pos, mode])

  // asked for location from the start picker: switch to it once it's on
  const wantMe = useRef(false)
  useEffect(() => {
    if (wantMe.current && pos) {
      wantMe.current = false
      setStartId('me')
    }
  }, [pos])

  const start: Start = useMemo(() => {
    if (startId === 'me' && pos) return { id: 'me', label: pos.source === 'demo' ? 'Demo spot' : 'Your location', lat: pos.lat, lng: pos.lng, private: true }
    const s = START_SPOTS.find(s => s.id === startId) ?? START_SPOTS[0]
    return { ...s, private: false }
  }, [startId, pos?.lat, pos?.lng, pos?.source])

  // the plan, rebuilt as bins and choices change (it's quick). geometry starts as straight lines
  const draft = useMemo(() => {
    const zoneBins = bins.filter(b => zone === 'All' || b.zone === zone)
    const online = zoneBins.filter(b => b.sensorStatus === 'online')
    const must = online.filter(b => fullest(b) >= threshold)
    const nearly = online.filter(b => fullest(b) >= NEARLY_AT && fullest(b) < threshold)
    const opts = { roundTrip, order, fill: fullest, maxDetour: ON_THE_WAY_M }
    let stops = orderStops(start, must, opts)
    let added: RouteBin[] = []
    if (onTheWayOn) ({ route: stops, added } = addOnTheWay(start, stops, nearly, opts))
    if (order === 'shortest' && added.length) stops = orderStops(start, stops, opts)

    // the old way: a loop past every bin in the zone (as short as it can be), stopping at each
    const everyBin = orderStops(start, zoneBins, { ...opts, order: 'shortest' })
    const baselineMin = walkMinutes(routeMeters(start, everyBin, roundTrip)) + CHECK_MIN * (zoneBins.length - stops.length) + EMPTY_MIN * stops.length
    const estimateMin = walkMinutes(routeMeters(start, stops, roundTrip)) + EMPTY_MIN * stops.length

    const points: LatLng[] = [start, ...stops, ...(roundTrip && stops.length ? [start] : [])]
    const legs = points.slice(1).map((p, i) => [points[i], p])
    // rounded so small gps wobble doesn't count as a new route
    const key = [start.id, start.lat.toFixed(4), start.lng.toFixed(4), roundTrip, ...stops.map(s => s.id)].join('|')
    return {
      key, start, stops, roundTrip, legs, points,
      onTheWay: added.map(b => b.id),
      skipped: zoneBins.length - stops.length,
      baselineMin, estimateMin,
      zoneTotal: zoneBins.length,
      offline: zoneBins.length - online.length,
    }
  }, [bins, zone, threshold, start, roundTrip, order, onTheWayOn])

  // ask openstreetmap for sidewalk paths between stops. a private start is never sent:
  // the leg from you to the first bin stays a straight line
  const pathPoints = useMemo(() => {
    const p = draft.points
    if (!start.private) return p
    return p.slice(1, draft.roundTrip && draft.stops.length ? -1 : undefined)
  }, [draft.key])
  const pathKey = pathPoints.map(p => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join(';')
  useEffect(() => {
    if (pathPoints.length < 2) return
    const ctrl = new AbortController()
    const timer = window.setTimeout(() => ctrl.abort(), 8000)
    fetchWalkingLegs(pathPoints, ctrl.signal).then(r => {
      if (r) setRouted({ key: pathKey, ...r })
    })
    return () => { window.clearTimeout(timer); ctrl.abort() }
  }, [pathKey])

  const livePlan: Plan = useMemo(() => {
    const n = draft.legs.length
    const legs = [...draft.legs]
    const legMeters = draft.legs.map(([a, b]) => walkMeters(a, b))
    const straight = new Array(n).fill(true)
    if (routed?.key === pathKey) {
      // which of the plan's legs the sidewalk paths cover
      const offset = start.private ? 1 : 0
      routed.legs.forEach((line, i) => {
        const at = i + offset
        if (at < n) {
          legs[at] = line
          legMeters[at] = routed.meters[i]
          straight[at] = false
        }
      })
    }
    return {
      key: draft.key, start: draft.start, stops: draft.stops, onTheWay: draft.onTheWay, roundTrip: draft.roundTrip,
      legs, legMeters, straight, skipped: draft.skipped, baselineMin: draft.baselineMin, estimateMin: draft.estimateMin,
    }
  }, [draft, routed, pathKey, start.private])

  const plan = mode === 'plan' || !active ? livePlan : active
  const walkM = plan.legMeters.reduce((s, m) => s + m, 0)
  const walkMin = walkMinutes(walkM)
  const totalMin = walkMin + EMPTY_MIN * plan.stops.length
  const saved = plan.baselineMin - plan.estimateMin
  const anyStraight = plan.straight.some(Boolean)
  const allStraight = plan.straight.every(Boolean)
  const doneCount = plan.stops.filter(s => done[s.id]).length
  const nextStop = plan.stops.find(s => !done[s.id]) ?? null
  const finished = mode !== 'plan' && plan.stops.length > 0 && !nextStop

  function begin(next: 'preview' | 'go') {
    setActive(livePlan)
    setDone({})
    setSelectedId(null)
    setMode(next)
  }
  function exit() {
    setMode('plan')
    setActive(null)
    setDone({})
  }
  function mark(id: string, how: DoneHow) {
    setDone(prev => (prev[id] ? prev : { ...prev, [id]: how }))
  }

  // preview: a walker moves along the path at speed, pausing to "empty" each bin
  const flat = useMemo(() => {
    const line: LatLng[] = []
    const stopAt: number[] = []
    let total = 0
    plan.legs.forEach((leg, i) => {
      const len = lineMeters(leg)
      line.push(...(i === 0 ? leg : leg.slice(1)))
      total += len
      if (i < plan.stops.length) stopAt.push(total)
    })
    return { line, stopAt, total }
  }, [plan])

  const [simMeters, setSimMeters] = useState(0)
  const [playing, setPlaying] = useState(false)
  const sim = useRef({ meters: 0, pauseUntil: 0, last: 0, doneIdx: new Set<number>() })
  useEffect(() => {
    if (mode !== 'preview') return
    sim.current = { meters: 0, pauseUntil: 0, last: 0, doneIdx: new Set() }
    setSimMeters(0)
    setPlaying(true)
  }, [mode])
  useEffect(() => {
    if (mode !== 'preview' || !playing) return
    // the whole walk plays in 12 to 32 seconds, whatever its length
    const seconds = Math.min(32, Math.max(12, plan.stops.length * 2.4 + 6))
    const speed = flat.total / seconds
    let raf = 0
    const frame = (now: number) => {
      const s = sim.current
      const dt = s.last ? Math.min(0.1, (now - s.last) / 1000) : 0
      s.last = now
      if (now >= s.pauseUntil) {
        s.meters = Math.min(flat.total, s.meters + speed * dt)
        // reached the next bin: stop there a moment while it's "emptied"
        const i = flat.stopAt.findIndex((at, idx) => at <= s.meters && !s.doneIdx.has(idx))
        if (i >= 0) {
          s.meters = flat.stopAt[i]
          s.doneIdx.add(i)
          s.pauseUntil = now + 650
          mark(plan.stops[i].id, 'sim')
        }
        setSimMeters(s.meters)
      }
      if (s.meters < flat.total) raf = requestAnimationFrame(frame)
      else setPlaying(false)
    }
    raf = requestAnimationFrame(frame)
    return () => { cancelAnimationFrame(raf); sim.current.last = 0 }
  }, [mode, playing, flat, plan.stops])

  function replay() {
    sim.current = { meters: 0, pauseUntil: 0, last: 0, doneIdx: new Set() }
    setSimMeters(0)
    setDone({})
    setPlaying(true)
  }

  const walker = mode === 'preview' && flat.line.length ? pointAlong(flat.line, simMeters) : null
  const simMin = flat.total ? walkMin * (simMeters / flat.total) + EMPTY_MIN * doneCount : 0

  // live: reaching a bin, or its sensor seeing it emptied, checks it off
  const distToNext = pos && nextStop ? metersBetween(pos, nextStop) : null
  const walkToNext = pos && nextStop ? walkMeters(pos, nextStop) : null
  useEffect(() => {
    if (mode !== 'go' || !pos || !nextStop || distToNext === null) return
    const radius = Math.min(35, Math.max(15, pos.accuracy))
    if (distToNext <= radius) mark(nextStop.id, 'visited')
  }, [mode, pos, nextStop, distToNext])
  useEffect(() => {
    if (mode !== 'go' || !active) return
    for (const s of active.stops) {
      const now = bins.find(b => b.id === s.id)
      if (now && !done[s.id] && fullest(now) < NEARLY_AT && fullest(s) >= NEARLY_AT) mark(s.id, 'sensor')
    }
  }, [mode, active, bins, done])

  // google maps can walk you there turn by turn: up to 10 stops in one link.
  // a private start is left out, so google uses the phone's own location
  const googleUrl = useMemo(() => {
    const stops = plan.stops.slice(0, 10)
    if (!stops.length) return null
    const ll = (p: LatLng) => `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`
    const dest = plan.roundTrip && plan.stops.length <= 9 && !plan.start.private ? plan.start : stops[stops.length - 1]
    const via = dest === stops[stops.length - 1] ? stops.slice(0, -1) : stops
    const q = new URLSearchParams({ api: '1', travelmode: 'walking', destination: ll(dest) })
    if (!plan.start.private) q.set('origin', ll(plan.start))
    if (via.length) q.set('waypoints', via.map(ll).join('|'))
    return `https://www.google.com/maps/dir/?${q.toString()}`
  }, [plan])

  const listRef = useRef<HTMLOListElement>(null)
  useEffect(() => {
    if (!selectedId) return
    listRef.current?.querySelector(`[data-stop="${CSS.escape(selectedId)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [selectedId])

  const chip = (label: string, value: string) => (
    <button
      key={value}
      onClick={() => setZone(value)}
      aria-pressed={zone === value}
      disabled={mode !== 'plan'}
      className={`px-4 min-h-10 rounded-full text-sm font-bold transition-colors ${zone === value ? 'bg-teal text-ivory' : 'bg-ivory/80 text-pine-muted hover:text-pine'}`}
    >
      {label}
    </button>
  )
  const zoneName = zone === 'All' ? 'your zones' : zone
  const offCampusStart = start.private && pos?.source === 'gps' && isOffCampus(pos)

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <button
          onClick={onBack}
          aria-label="Back to Pickup List"
          className="inline-flex items-center gap-1.5 glass text-pine text-sm font-bold pl-3 pr-4 min-h-11 rounded-full hover:bg-white/80 transition-colors"
        >
          <Svg d={ARROW_LEFT} />
          Pickup List
        </button>
        <h1 className="text-3xl lg:text-4xl font-bold text-pine tracking-tight">Walking route</h1>
        <span className="ml-auto"><LocationPill location={location} onAsk={onAskLocation} /></span>
      </div>

      <div className="flex flex-col lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(320px,380px)] gap-5 items-start">
        {/* right column first on phones: the numbers and buttons come before the map */}
        <div className="w-full space-y-4 lg:col-start-2 lg:row-start-1">

          {/* the headline numbers, or what's happening right now */}
          {mode === 'plan' && (
            <div className="rounded-[28px] p-5 glass-dark text-ivory">
              {plan.stops.length === 0 ? (
                <>
                  <p className="text-xs font-bold text-mist">Route for {zoneName}</p>
                  <p className="text-2xl font-bold mt-1">Nothing to walk to</p>
                  <p className="text-sm text-mist mt-1">No online bins in {zoneName} are at {threshold}% or more. Enjoy the break.</p>
                </>
              ) : (
                <>
                  <p className="text-xs font-bold text-mist">Route for {zoneName} · from {plan.start.label}</p>
                  <p className="text-[28px] font-bold leading-tight mt-1">
                    <span className="font-mono">{plan.stops.length}</span> {plan.stops.length === 1 ? 'stop' : 'stops'} · <span className="font-mono">{fmtMinutes(totalMin)}</span>
                  </p>
                  <p className="text-sm text-mist mt-1">
                    {fmtDistance(walkM)} walking ({fmtMinutes(walkMin)}) + about {EMPTY_MIN} min to empty each bin
                  </p>
                  {saved >= 1 && (
                    <p className="mt-3 flex items-start gap-2 bg-ivory/10 rounded-2xl px-3.5 py-2.5 text-[13px] font-semibold">
                      <span className="text-lime mt-0.5"><Svg d={SPARK} size={16} /></span>
                      <span>Saves about <b className="text-lime">{fmtMinutes(saved)}</b> vs. a loop past all {draft.zoneTotal} bins. Skips {plan.skipped} that don’t need a visit.</span>
                    </p>
                  )}
                  <div className="mt-4 grid grid-cols-2 gap-2">
                    <button onClick={() => begin('preview')} className="inline-flex items-center justify-center gap-1.5 min-h-12 rounded-full bg-ivory text-pine text-[15px] font-bold hover:bg-white transition-colors">
                      <Svg d={PLAY} size={16} />
                      Preview walk
                    </button>
                    <button
                      onClick={() => (pos ? begin('go') : onAskLocation())}
                      className="inline-flex items-center justify-center gap-1.5 min-h-12 rounded-full bg-lime text-pine text-[15px] font-bold hover:brightness-95 transition"
                    >
                      <Svg d={NAV} size={16} />
                      Start route
                    </button>
                  </div>
                  {googleUrl && (
                    <a href={googleUrl} target="_blank" rel="noreferrer" className="mt-2 flex items-center justify-center gap-1.5 min-h-11 rounded-full text-sm font-bold text-mist hover:text-ivory transition-colors">
                      <Svg d={EXTERNAL} size={15} />
                      Open in Google Maps{plan.stops.length > 10 ? ' (first 10 stops)' : ''}
                    </a>
                  )}
                </>
              )}
            </div>
          )}

          {mode === 'preview' && (
            <div className="rounded-[28px] p-5 glass-dark text-ivory" aria-live="polite">
              <p className="text-xs font-bold text-mist">Preview · sped up</p>
              <p className="text-[28px] font-bold leading-tight mt-1">
                {finished ? 'Route done' : `Stop ${Math.min(doneCount + 1, plan.stops.length)} of ${plan.stops.length}`}
              </p>
              <p className="text-sm text-mist mt-1">
                {finished
                  ? `${plan.stops.length} bins emptied in about ${fmtMinutes(totalMin)}, ${fmtDistance(walkM)} on foot.`
                  : nextStop && <>Heading to <b className="text-ivory">{nextStop.name}</b>, {nextStop.location}</>}
              </p>
              <div className="mt-4 h-2 rounded-full bg-ivory/15 overflow-hidden">
                <div className="h-full rounded-full bg-lime" style={{ width: `${flat.total ? (simMeters / flat.total) * 100 : 0}%` }} />
              </div>
              <p className="mt-1.5 text-xs font-semibold text-mist tabular-nums">{fmtMinutes(simMin)} of {fmtMinutes(totalMin)} on the clock</p>
              <div className="mt-4 grid grid-cols-2 gap-2">
                {finished ? (
                  <button onClick={replay} className="inline-flex items-center justify-center gap-1.5 min-h-12 rounded-full bg-ivory text-pine text-[15px] font-bold hover:bg-white transition-colors">
                    <Svg d={PLAY} size={16} />
                    Replay
                  </button>
                ) : (
                  <button onClick={() => setPlaying(p => !p)} className="inline-flex items-center justify-center gap-1.5 min-h-12 rounded-full bg-ivory text-pine text-[15px] font-bold hover:bg-white transition-colors">
                    <Svg d={playing ? PAUSE : PLAY} size={16} />
                    {playing ? 'Pause' : 'Resume'}
                  </button>
                )}
                <button onClick={exit} className="min-h-12 rounded-full bg-ivory/10 text-ivory text-[15px] font-bold hover:bg-ivory/20 transition-colors">Done</button>
              </div>
            </div>
          )}

          {mode === 'go' && (
            <div className="rounded-[28px] p-5 glass-dark text-ivory" aria-live="polite">
              {finished ? (
                <>
                  <p className="text-xs font-bold text-mist">Route complete</p>
                  <p className="text-[28px] font-bold leading-tight mt-1">All {plan.stops.length} stops done</p>
                  <p className="text-sm text-mist mt-1">Pickups get logged on their own when the sensors see the bins empty.</p>
                  <button onClick={exit} className="mt-4 w-full min-h-12 rounded-full bg-lime text-pine text-[15px] font-bold hover:brightness-95 transition">Plan another route</button>
                </>
              ) : nextStop && (
                <>
                  <p className="text-xs font-bold text-mist">Next stop · {doneCount + 1} of {plan.stops.length}</p>
                  <p className="text-[28px] font-bold leading-tight mt-1">{nextStop.name}</p>
                  <p className="text-sm text-mist truncate">{nextStop.location}</p>
                  <p className="mt-3 flex items-baseline gap-2">
                    {walkToNext !== null ? (
                      <>
                        <span className="font-mono text-3xl font-bold text-lime">{fmtDistance(walkToNext)}</span>
                        <span className="text-sm text-mist">about {fmtMinutes(walkMinutes(walkToNext))} away</span>
                      </>
                    ) : (
                      <span className="text-sm text-mist">Waiting for your location…</span>
                    )}
                  </p>
                  <p className="mt-2 text-[13px] font-medium text-mist">
                    {pos?.source === 'demo'
                      ? 'You’re on the demo spot, so you won’t move. Try Preview walk to see it play out.'
                      : 'It checks off by itself when you get there or the sensor sees it emptied. No buttons to tap.'}
                  </p>
                  <div className="mt-4 grid grid-cols-2 gap-2">
                    <button onClick={() => mark(nextStop.id, 'skipped')} className="min-h-12 rounded-full bg-ivory/10 text-ivory text-[15px] font-bold hover:bg-ivory/20 transition-colors">Skip this bin</button>
                    <button onClick={exit} className="min-h-12 rounded-full bg-ivory text-pine text-[15px] font-bold hover:bg-white transition-colors">End route</button>
                  </div>
                </>
              )}
            </div>
          )}

          {/* choices, only while planning */}
          {mode === 'plan' && (
            <div className="glass rounded-[28px] p-5 space-y-4">
              {zones.length > 1 && (
                <div>
                  <p className="text-xs font-bold text-pine mb-2">Zone</p>
                  <div className="flex flex-wrap gap-2" role="group" aria-label="Zone">
                    {zones.map(z => chip(z, z))}
                    {chip('All my zones', 'All')}
                  </div>
                </div>
              )}

              <label className="block">
                <span className="block text-xs font-bold text-pine mb-2">Start from</span>
                <select
                  value={startId}
                  onChange={e => {
                    if (e.target.value === 'me' && !pos) {
                      wantMe.current = true
                      onAskLocation()
                      return
                    }
                    setStartId(e.target.value)
                  }}
                  className="w-full min-h-11 rounded-2xl bg-ivory/85 px-3.5 text-[15px] font-bold text-pine outline-none focus:ring-2 focus:ring-teal/40"
                >
                  <option value="me">{pos ? (pos.source === 'demo' ? 'My location (demo spot)' : 'My location') : 'My location (turn on)'}</option>
                  {START_SPOTS.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
                </select>
                {offCampusStart && (
                  <span className="block mt-2 text-[13px] font-semibold text-status-warn-ink">You’re off campus, so the first leg is long. Pick a campus spot or use the demo spot.</span>
                )}
              </label>

              <div>
                <p className="text-xs font-bold text-pine mb-2">Order</p>
                <div className="grid grid-cols-2 bg-ivory/80 rounded-full p-1" role="group" aria-label="Route order">
                  {([['shortest', 'Shortest walk'], ['fullest', 'Fullest first']] as const).map(([v, label]) => (
                    <button key={v} onClick={() => setOrder(v)} aria-pressed={order === v}
                      className={`min-h-10 rounded-full text-sm font-bold transition-colors ${order === v ? 'bg-teal text-ivory' : 'text-pine-muted hover:text-pine'}`}
                    >{label}</button>
                  ))}
                </div>
              </div>

              <Toggle
                on={onTheWayOn}
                onChange={setOnTheWayOn}
                title="Grab nearly-full bins on the way"
                text={`Adds bins at ${NEARLY_AT}%+ when they’re under a minute off the path, so nobody walks back for them later.`}
              />
              <Toggle on={roundTrip} onChange={setRoundTrip} title="Return to start" text="End the route where it began." />

              <p className="text-xs text-pine-muted pt-1 border-t border-pine/[0.07]">
                Bins at {threshold}% or more go on the route (your alert level, change it in Settings).
                {draft.offline > 0 && ` ${draft.offline} offline ${draft.offline === 1 ? 'bin is' : 'bins are'} left off, since ${draft.offline === 1 ? 'its' : 'their'} reading may be old.`}
              </p>
            </div>
          )}
        </div>

        {/* the map, sticky beside the list on wide screens */}
        <div className="w-full lg:col-start-1 lg:row-start-1 lg:row-span-2 lg:sticky lg:top-6 space-y-2">
          <RouteMap
            plan={plan}
            done={done}
            nextId={mode === 'plan' ? null : nextStop?.id ?? null}
            selectedId={selectedId}
            walker={walker}
            user={pos}
            follow={mode === 'go' && pos && nextStop ? [pos, nextStop] : null}
            onSelect={setSelectedId}
          />
          <p className="text-xs text-pine-muted px-2">
            {plan.stops.length === 0 ? '' : allStraight
              ? 'Straight lines between stops (sidewalk paths load when you’re online).'
              : anyStraight
                ? 'Sidewalk paths from OpenStreetMap. The dashed leg from you is a straight line, so your location never leaves this device.'
                : 'Sidewalk paths from OpenStreetMap.'}
          </p>
        </div>

        {/* the stops, in order */}
        {plan.stops.length > 0 && (
          <section className="w-full lg:col-start-2 space-y-3">
            <h2 className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.12em] text-pine-muted px-1">
              Stops <span className="font-mono text-pine">{plan.stops.length}</span>
              {plan.onTheWay.length > 0 && <span className="normal-case tracking-normal font-semibold">· {plan.onTheWay.length} on the way</span>}
            </h2>
            <ol ref={listRef} className="space-y-2.5">
              <li className="flex items-center gap-3 px-4 py-2 text-sm font-bold text-pine-muted">
                <span className="w-9 h-9 rounded-full bg-pine text-ivory flex items-center justify-center shrink-0"><Svg d={start.private ? NAV : WALK} size={16} /></span>
                Start: {plan.start.label}
              </li>
              {plan.stops.map((s, i) => {
                const top = fullestStream(s)
                const how = done[s.id]
                const isNext = mode !== 'plan' && s.id === nextStop?.id
                const extra = plan.onTheWay.includes(s.id)
                return (
                  <li key={s.id} data-stop={s.id}>
                    <button
                      onClick={() => setSelectedId(id => (id === s.id ? null : s.id))}
                      aria-pressed={selectedId === s.id}
                      className={`w-full text-left glass rounded-3xl flex items-center gap-3 px-4 py-3.5 hover:bg-white/80 transition-colors ${how ? 'tint-olive opacity-80' : ''} ${isNext || selectedId === s.id ? 'ring-2 ring-teal/50 border-teal!' : ''}`}
                    >
                      <span
                        className="w-9 h-9 rounded-full shrink-0 flex items-center justify-center font-mono font-bold text-white"
                        style={{ backgroundColor: how ? OLIVE : fillHex(top.fill) }}
                      >
                        {how ? <Svg d={CHECK} size={16} /> : i + 1}
                      </span>
                      <span className="flex-1 min-w-0">
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="text-[16px] font-bold text-pine">{s.name}</span>
                          {extra && <span className="text-[11px] font-bold bg-warn-soft text-status-warn-ink rounded-full px-2 py-0.5">On the way</span>}
                          {how && (
                            <span className="text-[11px] font-bold bg-olive-soft text-olive-ink rounded-full px-2 py-0.5">
                              {{ visited: 'Reached', sensor: 'Emptied (sensor)', skipped: 'Skipped', sim: 'Emptied' }[how]}
                            </span>
                          )}
                        </span>
                        <span className="block text-[13px] text-pine-muted truncate">{s.location}</span>
                        <span className="block text-xs text-pine-muted mt-0.5">
                          {fmtDistance(plan.legMeters[i])} from {i === 0 ? 'start' : 'last stop'}
                        </span>
                      </span>
                      <span className="text-sm font-bold shrink-0 font-mono" style={{ color: how ? OLIVE : fillHex(top.fill) }}>{top.fill}%</span>
                    </button>
                  </li>
                )
              })}
              {plan.roundTrip && (
                <li className="flex items-center gap-3 px-4 py-2 text-sm font-bold text-pine-muted">
                  <span className="w-9 h-9 rounded-full bg-pine text-ivory flex items-center justify-center shrink-0"><Svg d={CHECK} size={16} /></span>
                  Back to {plan.start.label} · {fmtDistance(plan.legMeters[plan.legMeters.length - 1] ?? 0)}
                </li>
              )}
            </ol>
          </section>
        )}
      </div>
    </>
  )
}

function Toggle({ on, onChange, title, text }: { on: boolean; onChange: (on: boolean) => void; title: string; text: string }) {
  return (
    <div className="flex items-center gap-3">
      <div className="flex-1 min-w-0">
        <p className="text-[15px] font-bold text-pine">{title}</p>
        <p className="text-[13px] font-medium text-pine-muted">{text}</p>
      </div>
      <button role="switch" aria-checked={on} aria-label={title} onClick={() => onChange(!on)} className="relative shrink-0 w-14 h-11 flex items-center justify-center">
        <span className={`w-12 h-7 rounded-full transition-colors ${on ? 'bg-teal' : 'bg-pine/15'}`} />
        <span className={`absolute w-[22px] h-[22px] rounded-full bg-white shadow-[0_1px_3px_rgb(15_46_35/0.25)] transition-transform ${on ? 'translate-x-[10px]' : '-translate-x-[10px]'}`} />
      </button>
    </div>
  )
}

// map

const ll = (p: LatLng): LatLngTuple => [p.lat, p.lng]

function stopIcon(n: number, hex: string, state: 'todo' | 'next' | 'done' | 'selected', extra: boolean) {
  const label = state === 'done'
    ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5l10 -10"/></svg>'
    : String(n)
  const bg = state === 'done' ? OLIVE : hex
  const ring = state === 'selected' ? `, 0 0 0 3px ${TEAL}` : ''
  const border = extra && state !== 'done' ? `border:2.5px dashed #fff;` : 'border:2.5px solid #fff;'
  return divIcon({
    className: '',
    iconSize: [44, 44],
    iconAnchor: [22, 22],
    html: `<div class="w-full h-full flex items-center justify-center"><span class="relative flex items-center justify-center w-8 h-8 rounded-full font-mono text-[13px] font-bold text-white ${state === 'next' ? 'route-next' : ''}" style="background:${bg};${border}box-shadow:${PIN_SHADOW}${ring}">${label}</span></div>`,
  })
}

const START_ICON = divIcon({
  className: '',
  iconSize: [44, 44],
  iconAnchor: [22, 22],
  html: `<div class="w-full h-full flex items-center justify-center"><span class="flex items-center justify-center w-8 h-8 rounded-xl text-ivory" style="background:${PINE};border:2.5px solid #fff;box-shadow:${PIN_SHADOW}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 5a1 1 0 0 1 1 -1h7l1 2h5v8h-6l-1 -2h-6v8"/></svg></span></div>`,
})

const WALKER_ICON = divIcon({
  className: '',
  iconSize: [44, 44],
  iconAnchor: [22, 22],
  html: `<div class="w-full h-full flex items-center justify-center"><span class="flex items-center justify-center w-9 h-9 rounded-full text-pine" style="background:#D3EDA1;border:3px solid ${PINE};box-shadow:${PIN_SHADOW}"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="${WALK}"/></svg></span></div>`,
})

function RouteLayers({ plan, done, nextId, selectedId, walker, user, follow, onSelect }: RouteMapProps) {
  const map = useMap()

  // fit the whole route when it changes
  const fitKey = plan.key
  useEffect(() => {
    const pts = plan.legs.flat()
    if (pts.length === 0) {
      if (user) map.flyTo(ll(user), Math.max(map.getZoom(), 17), { duration: 0.6 })
      return
    }
    map.flyToBounds(latLngBounds(pts.map(ll)), { padding: [36, 36], maxZoom: 18, duration: 0.6 })
  }, [fitKey])

  // walking live: keep you and the next bin in view
  const followKey = follow ? `${follow[1].lat},${follow[1].lng}` : ''
  useEffect(() => {
    if (!follow) return
    map.flyToBounds(latLngBounds(follow.map(ll)), { padding: [60, 60], maxZoom: 19, duration: 0.6 })
  }, [followKey])

  // tapped in the list: center on it
  useEffect(() => {
    const s = plan.stops.find(s => s.id === selectedId)
    if (s) map.flyTo(ll(s), Math.max(map.getZoom(), 18), { duration: 0.5 })
  }, [selectedId])

  const doneIdx = plan.stops.map(s => !!done[s.id])
  return (
    <>
      {plan.legs.map((leg, i) => {
        // a leg is walked once the stop it leads to is done
        const walked = i < plan.stops.length ? doneIdx[i] : doneIdx.every(Boolean) && doneIdx.length > 0
        const positions = leg.map(ll)
        return (
          <Fragment key={`${plan.key}-${i}`}>
            <Polyline positions={positions} interactive={false} pathOptions={{ color: '#fff', weight: 9, opacity: 0.85, lineCap: 'round', lineJoin: 'round' }} />
            <Polyline
              positions={positions}
              interactive={false}
              pathOptions={{
                color: walked ? OLIVE : TEAL,
                weight: 5,
                opacity: walked ? 0.7 : 0.95,
                lineCap: 'round',
                lineJoin: 'round',
                dashArray: plan.straight[i] ? '1 10' : undefined,
              }}
            />
          </Fragment>
        )
      })}

      {!plan.start.private && <Marker position={ll(plan.start)} icon={START_ICON} title={`Start: ${plan.start.label}`} zIndexOffset={500} />}

      {plan.stops.map((s, i) => {
        const state = done[s.id] ? 'done' : s.id === nextId ? 'next' : s.id === selectedId ? 'selected' : 'todo'
        return (
          <Marker
            key={s.id}
            position={ll(s)}
            icon={stopIcon(i + 1, fillHex(fullest(s)), state, plan.onTheWay.includes(s.id))}
            title={`${i + 1}. ${s.name} · ${fullest(s)}%`}
            zIndexOffset={state === 'next' || state === 'selected' ? 1000 : 0}
            riseOnHover
            eventHandlers={{ click: () => onSelect(s.id) }}
          />
        )
      })}

      <UserLocationLayer pos={user} />
      {walker && <Marker position={ll(walker)} icon={WALKER_ICON} zIndexOffset={3000} interactive={false} keyboard={false} />}
    </>
  )
}

interface RouteMapProps {
  plan: Plan
  done: Record<string, DoneHow>
  nextId: string | null
  selectedId: string | null
  walker: LatLng | null
  user: UserLocation | null
  follow: [LatLng, LatLng] | null
  onSelect: (id: string | null) => void
}

function RouteMap(props: RouteMapProps) {
  const [initial] = useState(() => {
    const pts = props.plan.legs.flat()
    return pts.length
      ? { bounds: latLngBounds(pts.map(ll)), boundsOptions: { padding: [36, 36] as [number, number], maxZoom: 18 } }
      : { bounds: MAP_LIMIT }
  })
  return (
    <div data-lenis-prevent className="relative isolate h-[52vh] min-h-[320px] max-h-[680px] bg-white rounded-3xl border-[6px] border-white/80 shadow-[0_8px_24px_rgb(15_46_35/0.08)] overflow-hidden">
      <MapContainer {...initial} maxZoom={MAX_ZOOM} maxBounds={MAP_LIMIT} maxBoundsViscosity={1} className="h-full w-full">
        <BaseMap />
        <CampusFog />
        <RouteLayers {...props} />
      </MapContainer>
    </div>
  )
}
