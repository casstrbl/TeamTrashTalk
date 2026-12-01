import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'

// history page: fill levels over time for one tribin, from /api/tribins/{id}/history.
// kept in its own file so App.tsx only needs an import and one line

const BIN_HEIGHT_CM = 77 // same as Bin.BIN_HEIGHT in the backend, readings come back in cm
const WARN_AT = 50
const CRITICAL_AT = 80
const REFRESH_MS = 5000 // matches the dashboard refresh
const MAX_DRAWN = 160 // most points drawn per line, longer ranges get averaged down
const AUTO_MIN_POINTS = 12 // a range needs this many readings to be picked on its own

type Stream = 'Landfill' | 'Recycling' | 'Compost'
type Status = 'ok' | 'warn' | 'critical'
const STREAMS: Stream[] = ['Landfill', 'Recycling', 'Compost']

// same colors as the compartment bars on the other pages
const STREAM_COLOR: Record<Stream, string> = {
  Landfill: '#4A4A42',
  Recycling: '#1B5B65',
  Compost: '#798F53',
}

// ranges count back from the newest reading, so older demo data still shows
const RANGES = [
  { key: '10m', label: '10 min', ms: 10 * 60 * 1000 },
  { key: '1h', label: '1 hour', ms: 60 * 60 * 1000 },
  { key: '24h', label: '24 hours', ms: 24 * 60 * 60 * 1000 },
  { key: '7d', label: '7 days', ms: 7 * 24 * 60 * 60 * 1000 },
  { key: 'all', label: 'All', ms: Infinity },
] as const
type RangeKey = (typeof RANGES)[number]['key']

const STATUS_PILL: Record<Status, string> = {
  ok: 'bg-status-ok/15 text-status-ok-ink',
  warn: 'bg-status-warn/20 text-status-warn-ink',
  critical: 'bg-status-critical/15 text-status-critical-ink',
}
const STATUS_DOT: Record<Status, string> = {
  ok: 'bg-status-ok',
  warn: 'bg-status-warn',
  critical: 'bg-status-critical',
}
const STATUS_LABEL: Record<Status, string> = { ok: 'Good', warn: 'Warning', critical: 'Critical' }

// one row from the history endpoint
interface ApiReading {
  binID: number
  sensorID: number
  value: number
  unit: string
  timestamp: string
}

interface Point {
  t: number // ms since epoch
  pct: number // 0-100
  cm: number
}

// just what this page needs from a tribin, so it doesn't depend on App's types
interface HistoryBin {
  id: string
  name: string
  zone: string
  location: string
  compartments: { label: Stream; fill: number }[]
  sensorStatus: 'online' | 'offline'
}

type Group = Status | 'offline'

// groups on the overview, most urgent first
const GROUPS: { key: Group; title: string }[] = [
  { key: 'critical', title: 'Needs pickup' },
  { key: 'warn', title: 'Getting full' },
  { key: 'offline', title: 'Offline' },
  { key: 'ok', title: 'All good' },
]

const GROUP_DOT: Record<Group, string> = { ...STATUS_DOT, offline: 'bg-status-offline' }

function fullest(bin: HistoryBin) {
  return Math.max(0, ...bin.compartments.map(c => c.fill))
}

// same rule as the dashboard: the fullest compartment decides, offline wins
function groupOf(bin: HistoryBin): Group {
  return bin.sensorStatus === 'offline' ? 'offline' : statusOf(fullest(bin))
}

// bin ids end in 01 / 02 / 03 for landfill / recycling / compost
function streamOf(binID: number): Stream | null {
  return STREAMS[(binID % 100) - 1] ?? null
}

// the backend sends nanoseconds, the browser only wants milliseconds
function parseTime(timestamp: string) {
  return new Date(timestamp.replace(/(\.\d{3})\d+/, '$1')).getTime()
}

function toSeries(readings: ApiReading[]): Record<Stream, Point[]> {
  const out: Record<Stream, Point[]> = { Landfill: [], Recycling: [], Compost: [] }
  for (const r of readings) {
    const stream = streamOf(r.binID)
    const t = parseTime(r.timestamp)
    if (!stream || Number.isNaN(t)) continue
    const pct = Math.min(100, Math.max(0, (r.value / BIN_HEIGHT_CM) * 100))
    out[stream].push({ t, pct, cm: r.value })
  }
  for (const s of STREAMS) out[s].sort((a, b) => a.t - b.t)
  return out
}

function statusOf(fill: number): Status {
  if (fill >= CRITICAL_AT) return 'critical'
  if (fill >= WARN_AT) return 'warn'
  return 'ok'
}

// averages neighbors together so a long range stays smooth and fast to draw
function downsample(points: Point[], max: number): Point[] {
  if (points.length <= max) return points
  const size = Math.ceil(points.length / max)
  const out: Point[] = []
  for (let i = 0; i < points.length; i += size) {
    const chunk = points.slice(i, i + size)
    const avg = (f: (p: Point) => number) => chunk.reduce((s, p) => s + f(p), 0) / chunk.length
    out.push({ t: avg(p => p.t), pct: avg(p => p.pct), cm: avg(p => p.cm) })
  }
  out[out.length - 1] = points[points.length - 1] // the newest reading stays exact
  return out
}

// smooth line through the points that never bends past them (monotone cubic)
function smoothPath(xy: [number, number][]) {
  const n = xy.length
  if (n === 0) return ''
  if (n === 1) return `M${xy[0][0]},${xy[0][1]}`
  const dx: number[] = []
  const slope: number[] = []
  for (let i = 0; i < n - 1; i++) {
    dx.push(xy[i + 1][0] - xy[i][0])
    slope.push(dx[i] === 0 ? 0 : (xy[i + 1][1] - xy[i][1]) / dx[i])
  }
  const tan: number[] = [slope[0]]
  for (let i = 1; i < n - 1; i++) tan.push(slope[i - 1] * slope[i] <= 0 ? 0 : (slope[i - 1] + slope[i]) / 2)
  tan.push(slope[n - 2])
  for (let i = 0; i < n - 1; i++) {
    if (slope[i] === 0) {
      tan[i] = 0
      tan[i + 1] = 0
      continue
    }
    const a = tan[i] / slope[i]
    const b = tan[i + 1] / slope[i]
    const h = a * a + b * b
    if (h > 9) {
      const k = 3 / Math.sqrt(h)
      tan[i] = k * a * slope[i]
      tan[i + 1] = k * b * slope[i]
    }
  }
  let d = `M${xy[0][0].toFixed(1)},${xy[0][1].toFixed(1)}`
  for (let i = 0; i < n - 1; i++) {
    const third = dx[i] / 3
    const c1x = xy[i][0] + third
    const c1y = xy[i][1] + tan[i] * third
    const c2x = xy[i + 1][0] - third
    const c2y = xy[i + 1][1] - tan[i + 1] * third
    d += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${xy[i + 1][0].toFixed(1)},${xy[i + 1][1].toFixed(1)}`
  }
  return d
}

function fmtTime(t: number, span: number) {
  const d = new Date(t)
  if (span > 24 * 60 * 60 * 1000) return d.toLocaleDateString([], { month: 'short', day: 'numeric' })
  const opts: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' }
  if (span <= 10 * 60 * 1000) opts.second = '2-digit'
  return d.toLocaleTimeString([], opts)
}

// the reading closest in time to t
function nearest(points: Point[], t: number): Point | undefined {
  let best: Point | undefined
  for (const p of points) {
    if (!best || Math.abs(p.t - t) < Math.abs(best.t - t)) best = p
  }
  return best
}

// one row per moment: the three compartments are read together, so readings a few seconds
// apart belong to the same row. newest first
interface Row {
  t: number
  values: Partial<Record<Stream, Point>>
}
function toRows(series: Record<Stream, Point[]>): Row[] {
  const all = STREAMS.flatMap(s => series[s].map(p => ({ s, p }))).sort((a, b) => a.p.t - b.p.t)
  const rows: Row[] = []
  for (const { s, p } of all) {
    const last = rows[rows.length - 1]
    if (last && p.t - last.t <= 5000 && !last.values[s]) last.values[s] = p
    else rows.push({ t: p.t, values: { [s]: p } })
  }
  return rows.reverse()
}

function downloadCsv(filename: string, rows: (string | number)[][]) {
  const cell = (v: string | number) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v))
  const url = URL.createObjectURL(new Blob([rows.map(r => r.map(cell).join(',')).join('\n')], { type: 'text/csv' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

// same columns for one bin or all bins: one row per compartment per reading
const CSV_HEADER = ['Bin ID', 'Location', 'Zone', 'Waste stream', 'Fill (%)', 'Date', 'Time']
type CsvRow = { t: number; cells: (string | number)[] }

function binCsvRows(bin: HistoryBin, rows: Row[]): CsvRow[] {
  const pad = (n: number) => String(n).padStart(2, '0')
  const out: CsvRow[] = []
  for (const r of [...rows].reverse()) {
    const d = new Date(r.t)
    const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    for (const st of STREAMS) {
      const p = r.values[st]
      if (p) out.push({ t: r.t, cells: [bin.id, bin.location, bin.zone, st, Math.round(p.pct), date, time] })
    }
  }
  return out
}

// the glass "export csv" pill, used on the overview and on a single bin
function ExportButton({ onClick, disabled, busy, title, onPage }: { onClick: () => void; disabled?: boolean; busy?: boolean; title: string; onPage?: boolean }) {
  // onPage: sits on the aura next to the bin picker, so it matches the picker's glass and height
  const look = onPage
    ? 'glass-blur hover:bg-white/80 rounded-full pl-4 pr-5 min-h-12 text-[15px]'
    : 'bg-ivory/80 hover:bg-ivory rounded-full pl-3 pr-3.5 min-h-10 text-xs'
  return (
    <button
      onClick={onClick}
      disabled={disabled || busy}
      title={title}
      className={`inline-flex items-center gap-1.5 shrink-0 font-bold text-pine transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${look}`}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-2M7 11l5 5l5 -5M12 4l0 12" /></svg>
      {busy ? 'Exporting…' : 'Export CSV'}
    </button>
  )
}

const TILE = 'rounded-3xl p-5 desk:p-6 glass'

// type a bin number or place, or open the list and pick one. "All bins" is the overview
function BinPicker({ bins, value, onPick }: { bins: HistoryBin[]; value: string | null; onPick: (id: string | null) => void }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const boxRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const picked = bins.find(b => b.id === value)

  // fullest first, then whatever matches the typing (name, number, place or zone)
  const q = query.trim().toLowerCase()
  const sorted = [...bins].sort((a, b) => fullest(b) - fullest(a))
  const matches = q ? sorted.filter(b => `${b.name} ${b.id} ${b.location} ${b.zone}`.toLowerCase().includes(q)) : sorted
  const showAll = !q || 'all bins'.includes(q)
  const options: { id: string | null; bin?: HistoryBin }[] = [...(showAll ? [{ id: null }] : []), ...matches.map(b => ({ id: b.id, bin: b }))]
  const optionId = (i: number) => `history-bin-option-${i}`

  // a tap anywhere else closes the list
  useEffect(() => {
    if (!open) return
    const onDown = (e: globalThis.PointerEvent) => { if (!boxRef.current?.contains(e.target as Node)) setOpen(false) }
    window.addEventListener('pointerdown', onDown)
    return () => window.removeEventListener('pointerdown', onDown)
  }, [open])

  // keep the highlighted option in view while using the arrow keys
  useEffect(() => {
    if (open) document.getElementById(optionId(active))?.scrollIntoView({ block: 'nearest' })
  }, [active, open])

  function pick(id: string | null) {
    onPick(id)
    setOpen(false)
    setQuery('')
    inputRef.current?.blur()
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) return setOpen(true)
      const step = e.key === 'ArrowDown' ? 1 : -1
      setActive(i => Math.min(options.length - 1, Math.max(0, i + step)))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const o = options[active]
      if (open && o) pick(o.id)
    } else if (e.key === 'Escape') {
      setOpen(false)
      setQuery('')
      inputRef.current?.blur()
    }
  }

  const shown = open ? query : picked ? `${picked.name} · ${picked.location}` : 'All bins'
  return (
    <div ref={boxRef} className="relative z-20 w-full max-w-lg">
      <label htmlFor="history-bin" className="sr-only">Pick a bin</label>
      <svg viewBox="0 0 24 24" className="w-5 h-5 absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none text-pine-muted" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 10m-7 0a7 7 0 1 0 14 0a7 7 0 1 0 -14 0M21 21l-6 -6" /></svg>
      <input
        ref={inputRef}
        id="history-bin"
        role="combobox"
        aria-expanded={open}
        aria-controls="history-bin-list"
        aria-autocomplete="list"
        aria-activedescendant={open && options[active] ? optionId(active) : undefined}
        autoComplete="off"
        value={shown}
        placeholder="Type a bin number or place"
        onFocus={e => { setOpen(true); setQuery(''); setActive(0); e.currentTarget.select() }}
        onClick={() => setOpen(true)}
        onChange={e => { setQuery(e.target.value); setOpen(true); setActive(0) }}
        onKeyDown={onKeyDown}
        className="w-full min-h-12 glass-blur rounded-full pl-12 pr-12 text-[15px] font-bold text-pine placeholder:text-pine-muted placeholder:font-semibold outline-none focus:ring-2 focus:ring-teal/30 truncate"
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label={open ? 'Close bin list' : 'Open bin list'}
        onClick={() => { if (open) setOpen(false); else inputRef.current?.focus() }}
        className="absolute right-1 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full flex items-center justify-center text-pine hover:bg-pine/5"
      >
        <svg viewBox="0 0 24 24" className={`w-5 h-5 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
      {open && (
        <ul
          id="history-bin-list"
          role="listbox"
          aria-label="Bins"
          data-lenis-prevent
          className="absolute left-0 right-0 top-full mt-2 max-h-80 overflow-y-auto glass-blur bg-white/[0.96]! rounded-3xl p-1.5 shadow-xl origin-top animate-pop-in motion-reduce:animate-none"
        >
          {options.length === 0 && <li className="px-4 py-3 text-sm font-semibold text-pine-muted">No bins match “{query.trim()}”</li>}
          {options.map((o, i) => {
            const b = o.bin
            const selected = o.id === value
            return (
              <li
                key={o.id ?? 'all'}
                id={optionId(i)}
                role="option"
                aria-selected={selected}
                onPointerDown={e => e.preventDefault()}
                onClick={() => pick(o.id)}
                onPointerEnter={() => setActive(i)}
                className={`flex items-center gap-3 min-h-11 px-3.5 py-2 rounded-2xl cursor-pointer transition-colors ${i === active ? 'bg-pine/[0.06]' : ''}`}
              >
                {b ? (
                  <>
                    <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${b.sensorStatus === 'offline' ? 'bg-status-offline' : STATUS_DOT[statusOf(fullest(b))]}`} />
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm font-bold text-pine">{b.name}</span>
                      <span className="block text-xs font-medium text-pine-muted truncate">{b.location} · {b.zone}</span>
                    </span>
                    <span className="text-xs font-bold text-pine-muted tabular-nums">{b.sensorStatus === 'offline' ? 'Offline' : `${Math.round(fullest(b))}%`}</span>
                  </>
                ) : (
                  <span className="flex-1 text-sm font-bold text-pine">All bins <span className="font-medium text-pine-muted">· overview</span></span>
                )}
                {selected && <svg viewBox="0 0 24 24" className="w-4 h-4 text-teal shrink-0" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12l5 5l10 -10" /></svg>}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

function Message({ title, text }: { title: string; text: string }) {
  return (
    <div className={`${TILE} py-16 text-center`}>
      <p className="text-lg font-semibold text-pine">{title}</p>
      <p className="text-sm text-pine-muted mt-1 max-w-md mx-auto">{text}</p>
    </div>
  )
}

// tiny line for the compartment tiles
function Sparkline({ points, color }: { points: Point[]; color: string }) {
  const w = 120
  const h = 36
  if (points.length < 2) return <div className="h-9" />
  const t0 = points[0].t
  const span = points[points.length - 1].t - t0 || 1
  // scaled to its own low and high (at least 10 points apart) so small changes still show
  const lo = Math.min(...points.map(p => p.pct))
  const hi = Math.max(lo + 10, ...points.map(p => p.pct))
  const xy = downsample(points, 40).map((p): [number, number] => [(p.t - t0) / span * w, 3 + (1 - (p.pct - lo) / (hi - lo)) * (h - 6)])
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="w-full h-9" aria-hidden="true">
      <path d={smoothPath(xy)} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

// campus average per compartment, from the bins that are online
function Overview({ bins }: { bins: HistoryBin[] }) {
  const online = bins.filter(b => b.sensorStatus === 'online')
  return (
    <div className="grid grid-cols-3 gap-3 desk:gap-4">
      {STREAMS.map(s => {
        const fills = online.map(b => b.compartments.find(c => c.label === s)?.fill).filter((f): f is number => f !== undefined)
        const avg = fills.length ? Math.round(fills.reduce((a, b) => a + b, 0) / fills.length) : null
        const full = fills.filter(f => f >= CRITICAL_AT).length
        return (
          <div key={s} className="rounded-3xl p-3 sm:p-5 glass">
            <span className="flex items-center gap-1.5 text-xs sm:text-sm font-medium text-pine">
              <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: STREAM_COLOR[s] }} />
              {s}
            </span>
            <p className="flex items-baseline gap-1 mt-2 sm:mt-3">
              <span className="text-2xl sm:text-4xl font-bold text-pine tabular-nums">{avg ?? '–'}</span>
              <span className="text-xs text-pine-muted">% avg</span>
            </p>
            <div className="h-1.5 rounded-full bg-pine/10 mt-2 sm:mt-3 overflow-hidden">
              <div className="h-full rounded-full" style={{ width: `${avg ?? 0}%`, backgroundColor: STREAM_COLOR[s] }} />
            </div>
            <p className={`text-[11px] sm:text-xs mt-2 ${full ? 'text-status-critical-ink font-semibold' : 'text-pine-muted'}`}>
              {full ? `${full} full` : 'None full'}
            </p>
          </div>
        )
      })}
    </div>
  )
}

// three little fill bars, one per compartment
function MiniBars({ bin }: { bin: HistoryBin }) {
  const offline = bin.sensorStatus === 'offline'
  return (
    <div className="flex items-end gap-2.5 shrink-0">
      {STREAMS.map(s => {
        const fill = bin.compartments.find(c => c.label === s)?.fill ?? 0
        return (
          <div key={s} className="flex flex-col items-center gap-1" title={`${s} ${Math.round(fill)}%`}>
            <div className="w-2 h-8 rounded-full bg-pine/10 overflow-hidden flex items-end">
              <div className={`w-full rounded-full ${offline ? 'bg-status-offline' : STATUS_DOT[statusOf(fill)]}`} style={{ height: `${Math.min(100, fill)}%` }} />
            </div>
            <span className="text-[10px] text-pine-muted tabular-nums leading-none">{Math.round(fill)}</span>
          </div>
        )
      })}
    </div>
  )
}

// every bin, sorted into status groups, tap one to see its history
function BinGroups({ bins, onPick }: { bins: HistoryBin[]; onPick: (id: string) => void }) {
  return (
    <div className="grid gap-5 desk:gap-6">
      {GROUPS.map(g => {
        const list = bins.filter(b => groupOf(b) === g.key).sort((a, b) => fullest(b) - fullest(a))
        if (list.length === 0) return null
        return (
          <section key={g.key}>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-pine mb-2 px-1">
              <span className={`w-2 h-2 rounded-full ${GROUP_DOT[g.key]}`} />
              {g.title}
              <span className="text-pine-muted font-normal">{list.length}</span>
            </h2>
            <div className="grid gap-2 md:grid-cols-2">
              {list.map(b => (
                <button
                  key={b.id}
                  onClick={() => onPick(b.id)}
                  className="flex items-center justify-between gap-3 glass rounded-2xl pl-4 pr-3 py-3 text-left hover:bg-white/80 transition-colors"
                >
                  <span className="min-w-0">
                    <span className="block font-semibold text-pine truncate">{b.name}</span>
                    <span className="block text-xs text-pine-muted truncate">{b.location} · {b.zone}</span>
                  </span>
                  <span className="flex items-center gap-3">
                    <MiniBars bin={b} />
                    <svg viewBox="0 0 24 24" className="w-4 h-4 text-pine-muted" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
                  </span>
                </button>
              ))}
            </div>
          </section>
        )
      })}
    </div>
  )
}

const PAD = { l: 36, r: 18, t: 40, b: 30 }

function FillChart({ points, color, label, hoverT, onHover }: {
  points: Point[]
  color: string
  label: string
  hoverT: number | null
  onHover: (t: number | null) => void
}) {
  // drawn at the tile's real width, so labels stay the same size on a phone and a desktop
  const boxRef = useRef<HTMLDivElement>(null)
  const [W, setW] = useState(640)
  useEffect(() => {
    const el = boxRef.current
    if (!el) return
    const ro = new ResizeObserver(entries => setW(Math.max(260, Math.round(entries[0].contentRect.width))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const H = W < 480 ? 220 : 250
  const INNER_W = W - PAD.l - PAD.r
  const INNER_H = H - PAD.t - PAD.b

  const tMin = points[0].t
  const tMax = points[points.length - 1].t
  const span = tMax - tMin
  const x = (t: number) => PAD.l + (span === 0 ? INNER_W / 2 : ((t - tMin) / span) * INNER_W)
  const y = (pct: number) => PAD.t + (1 - pct / 100) * INNER_H
  const bottom = PAD.t + INNER_H

  const xy = points.map((p): [number, number] => [x(p.t), y(p.pct)])
  const line = smoothPath(xy)
  const area = xy.length > 1 ? `${line} L${xy[xy.length - 1][0].toFixed(1)},${bottom} L${xy[0][0].toFixed(1)},${bottom} Z` : ''

  // the marked reading: under the pointer, otherwise the newest one
  const active = (hoverT === null ? points[points.length - 1] : nearest(points, hoverT))!
  const ax = x(active.t)
  const ay = y(active.pct)
  const pillText = `${Math.round(active.pct)}%`
  const pillW = 14 + pillText.length * 8
  const pillX = Math.min(W - PAD.r - pillW, Math.max(PAD.l, ax - pillW / 2))

  // fewer time labels on narrow screens so they don't run together
  const fracs = W < 480 ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1]
  const ticks = span === 0 ? [tMin] : fracs.map(f => tMin + f * span)
  const activeTick = nearest(ticks.map(t => ({ t, pct: 0, cm: 0 })), active.t)?.t

  function onMove(e: PointerEvent<SVGSVGElement>) {
    if (span === 0) return
    const rect = e.currentTarget.getBoundingClientRect()
    const vx = ((e.clientX - rect.left) / rect.width) * W
    const frac = Math.min(1, Math.max(0, (vx - PAD.l) / INNER_W))
    onHover(tMin + frac * span)
  }

  return (
    <div ref={boxRef}>
    <svg
      viewBox={`0 0 ${W} ${H}`}
      width="100%"
      className="block h-auto touch-pan-y select-none"
      role="img"
      aria-label={`${label} fill level over time, from ${Math.round(points[0].pct)}% to ${Math.round(points[points.length - 1].pct)}%. The list of latest readings has the exact values.`}
      onPointerMove={onMove}
      onPointerLeave={() => onHover(null)}
    >
      <defs>
        <linearGradient id="history-area" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity={0.16} />
          <stop offset="100%" stopColor={color} stopOpacity={0} />
        </linearGradient>
        <linearGradient id="history-bar" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity={0.55} />
          <stop offset="100%" stopColor={color} stopOpacity={0} />
        </linearGradient>
      </defs>

      {/* percent labels, no gridlines, like the reference */}
      {[0, 25, 50, 75, 100].map(g => (
        <text key={g} x={PAD.l - 10} y={y(g) + 4} textAnchor="end" fontSize={11} fill="#5B6B60">{g}</text>
      ))}

      {/* warning and critical levels, same cutoffs as the status colors */}
      <line x1={PAD.l} x2={W - PAD.r} y1={y(WARN_AT)} y2={y(WARN_AT)} stroke="#D4A13A" strokeOpacity={0.6} strokeWidth={1} strokeDasharray="3 5" />
      <line x1={PAD.l} x2={W - PAD.r} y1={y(CRITICAL_AT)} y2={y(CRITICAL_AT)} stroke="#B4463F" strokeOpacity={0.6} strokeWidth={1} strokeDasharray="3 5" />

      {area && <path d={area} fill="url(#history-area)" />}

      {/* soft bar dropping from the marked reading */}
      <rect x={ax - 6} y={ay} width={12} height={Math.max(0, bottom - ay)} rx={6} fill="url(#history-bar)" />

      <path d={line} fill="none" stroke={color} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />

      <circle cx={ax} cy={ay} r={6} fill="white" stroke={color} strokeWidth={2.5} />

      {/* value pill above the marked reading */}
      <rect x={pillX} y={ay - 36} width={pillW} height={24} rx={12} fill="#0F2E23" />
      <text x={pillX + pillW / 2} y={ay - 20} textAnchor="middle" fontSize={12} fontWeight={600} fill="#F4F1DE">{pillText}</text>

      {/* time labels, the one nearest the marked reading is darker */}
      {ticks.map((t, i) => (
        <text
          key={i}
          x={x(t)}
          y={H - 8}
          textAnchor={ticks.length === 1 ? 'middle' : i === 0 ? 'start' : i === ticks.length - 1 ? 'end' : 'middle'}
          fontSize={11}
          fontWeight={t === activeTick ? 600 : 400}
          fill={t === activeTick ? '#0F2E23' : '#5B6B60'}
        >
          {fmtTime(t, span)}
        </text>
      ))}
    </svg>
    </div>
  )
}

export default function HistoryPage({ bins, sampleData, canExport }: { bins: HistoryBin[]; sampleData: boolean; canExport: boolean }) {
  // starts on the fullest bin, like the mockup. null = the all-bins overview
  const [binId, setBinId] = useState<string | null>(() => {
    const online = bins.filter(b => b.sensorStatus === 'online')
    return [...(online.length ? online : bins)].sort((a, b) => fullest(b) - fullest(a))[0]?.id ?? null
  })
  const [stream, setStream] = useState<Stream>('Landfill')
  // null until someone picks: then the shortest range with enough readings to draw a real line
  // (live readings fill 10 min, a demo week needs 7 days)
  const [pickedRange, setRange] = useState<RangeKey | null>(null)
  const [series, setSeries] = useState<Record<Stream, Point[]> | null>(null)
  const [seriesId, setSeriesId] = useState<string | null>(null) // which bin `series` belongs to
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [hoverT, setHoverT] = useState<number | null>(null)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState(false)

  // if the picked bin isn't in the list any more (zone change), go back to the overview
  const bin = bins.find(b => b.id === binId)
  const activeId = bin?.id

  useEffect(() => {
    if (!activeId || sampleData) return
    const apiUrl = import.meta.env.VITE_API_URL ?? ''
    let active = true
    let busy = false
    setSeries(null)
    setStatus('loading')

    async function load() {
      if (busy) return
      busy = true
      try {
        const res = await fetch(`${apiUrl}/api/tribins/${activeId}/history`, { cache: 'no-store' })
        if (!res.ok) throw new Error('history request failed')
        const data: ApiReading[] = await res.json()
        if (active) {
          setSeries(toSeries(data))
          setSeriesId(activeId ?? null)
          setStatus('ready')
        }
      } catch {
        // keep whatever we already had, just flag it
        if (active) setStatus('error')
      } finally {
        busy = false
      }
    }

    void load()
    const timer = window.setInterval(() => { void load() }, REFRESH_MS)
    return () => { active = false; window.clearInterval(timer) }
  }, [activeId, sampleData])

  // picked once per bin when its readings first arrive, so the chart doesn't jump while live
  // readings keep coming in
  const [autoRange, setAutoRange] = useState<{ id: string; key: RangeKey } | null>(null)
  useEffect(() => {
    if (!series || !activeId || seriesId !== activeId || autoRange?.id === activeId) return
    const newest = Math.max(...STREAMS.map(s => series[s][series[s].length - 1]?.t ?? -Infinity))
    const week = RANGES.find(r => r.key === '7d')!.ms
    const oldest = Math.min(...STREAMS.map(s => series[s].find(p => newest - p.t <= week)?.t ?? Infinity))
    const enough = (ms: number) => STREAMS.some(s => series[s].filter(p => newest - p.t <= ms).length >= AUTO_MIN_POINTS)
    // days of readings (like a demo week) open on the week; a few live minutes on a short range
    const key: RangeKey = newest - oldest > 36 * 60 * 60 * 1000 ? '7d' : RANGES.find(r => enough(r.ms))?.key ?? 'all'
    setAutoRange({ id: activeId, key })
  }, [series, seriesId, activeId, autoRange])
  const range: RangeKey = pickedRange ?? (autoRange && autoRange.id === activeId ? autoRange.key : '10m')

  // every compartment cut down to the picked range
  const windowed = useMemo(() => {
    const out: Record<Stream, Point[]> = { Landfill: [], Recycling: [], Compost: [] }
    if (!series) return out
    const newest = Math.max(...STREAMS.map(s => series[s][series[s].length - 1]?.t ?? -Infinity))
    const ms = RANGES.find(r => r.key === range)!.ms
    for (const s of STREAMS) out[s] = series[s].filter(p => newest - p.t <= ms)
    return out
  }, [series, range])
  const rows = useMemo(() => toRows(windowed), [windowed])

  const hasData = STREAMS.some(s => windowed[s].length > 0)
  // if the picked compartment has nothing, show one that does
  const shown: Stream = windowed[stream].length > 0 ? stream : STREAMS.find(s => windowed[s].length > 0) ?? stream
  const points = windowed[shown]
  const drawn = useMemo(() => downsample(points, MAX_DRAWN), [points])

  if (bins.length === 0) {
    return (
      <>
        <h1 className="text-3xl lg:text-4xl font-bold text-pine tracking-tight">History</h1>
        <Message title="No bins to show" text="Once you have a zone with bins, their fill history will show up here." />
      </>
    )
  }

  function openBin(id: string | null) {
    setBinId(id)
    setHoverT(null)
  }

  const picker = <BinPicker bins={bins} value={activeId ?? null} onPick={openBin} />

  // every bin's readings in one file, asked for when the button is pressed (the overview
  // only has each bin's current fill). editors only
  async function exportAll() {
    const apiUrl = import.meta.env.VITE_API_URL ?? ''
    setExporting(true)
    setExportError(false)
    try {
      const perBin = await Promise.all(bins.map(async b => {
        const res = await fetch(`${apiUrl}/api/tribins/${b.id}/history`, { cache: 'no-store' })
        if (!res.ok) throw new Error('history request failed')
        const data: ApiReading[] = await res.json()
        return binCsvRows(b, toRows(toSeries(data)))
      }))
      const all = perBin.flat().sort((a, b) => a.t - b.t)
      const d = new Date()
      const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      downloadCsv(`all-bins-history-${day}.csv`, [CSV_HEADER, ...all.map(r => r.cells)])
    } catch {
      setExportError(true)
    } finally {
      setExporting(false)
    }
  }

  if (!bin) {
    return (
      <>
        <h1 className="text-3xl lg:text-4xl font-bold text-pine tracking-tight">History</h1>
        {/* editors get export next to the picker, lined up with the cards' right edge */}
        {canExport && !sampleData ? (
          <div className="space-y-2">
            <div className="flex items-center gap-3">
              <div className="flex-1 min-w-0">{picker}</div>
              <ExportButton onPage onClick={() => void exportAll()} busy={exporting} title="Download every reading for every bin as a spreadsheet (CSV)" />
            </div>
            {exportError && <p role="alert" className="text-xs font-semibold text-status-critical-ink text-right">Can’t reach the backend, try again once it’s running.</p>}
          </div>
        ) : picker}
        <div key="all" className="space-y-5 md:space-y-6 animate-page-in motion-reduce:animate-none">
          <Overview bins={bins} />
          <BinGroups bins={bins} onPick={openBin} />
        </div>
      </>
    )
  }

  const latest = points[points.length - 1]
  const active = hoverT === null || points.length === 0 ? latest : nearest(points, hoverT)
  const pcts = points.map(p => p.pct)
  const stats = points.length
    ? [
        { label: 'Average', value: pcts.reduce((s, v) => s + v, 0) / pcts.length },
        { label: 'Lowest', value: Math.min(...pcts) },
        { label: 'Highest', value: Math.max(...pcts) },
      ]
    : []
  const span = rows.length ? rows[0].t - rows[rows.length - 1].t : 0
  const offline = bin.sensorStatus === 'offline'

  function pickStream(s: Stream) {
    setStream(s)
    setHoverT(null)
  }

  // this bin's readings in the picked time range, oldest first. editors only (the client brief)
  function exportCsv() {
    if (!bin) return
    const label = RANGES.find(r => r.key === range)!.label.replace(' ', '')
    downloadCsv(`${bin.id.toLowerCase()}-history-${label}.csv`, [CSV_HEADER, ...binCsvRows(bin, rows).map(r => r.cells)])
  }

  return (
    <>
      <h1 className="text-3xl lg:text-4xl font-bold text-pine tracking-tight">History</h1>
      {picker}

      {/* keyed by the bin, so picking another one dissolves into it */}
      <div key={bin.id} className="space-y-5 md:space-y-6 animate-page-in motion-reduce:animate-none">
      {/* the bin, with how full each compartment is right now */}
      <div className={`${TILE} flex items-center gap-5`}>
        <div className="flex-1 min-w-0">
          <h2 className="text-2xl md:text-[26px] font-bold text-pine leading-tight">{bin.name}</h2>
          <p className="text-sm text-pine-muted mt-0.5">{bin.location} · {bin.zone}</p>
          {!sampleData && (
            <p className="flex items-center gap-1.5 text-xs text-pine-muted mt-2">
              <span className={`w-1.5 h-1.5 rounded-full ${status === 'error' ? 'bg-status-critical' : 'bg-status-ok'}`} />
              {status === 'error' ? 'Can’t reach the backend, showing the last readings we had' : `Live, updates every ${REFRESH_MS / 1000} seconds`}
            </p>
          )}
        </div>
        <div className="flex items-end gap-3 sm:gap-4 shrink-0" aria-label="Fill right now">
          {STREAMS.map(s => {
            const fill = Math.round(bin.compartments.find(c => c.label === s)?.fill ?? 0)
            return (
              <div key={s} className="flex flex-col items-center gap-1.5" title={`${s} ${fill}%`}>
                <div className="w-7 sm:w-8 h-14 sm:h-16 rounded-[10px] bg-pine/10 overflow-hidden flex items-end">
                  <div className="w-full" style={{ height: `${Math.min(100, fill)}%`, backgroundColor: offline ? '#9A9A8E' : STREAM_COLOR[s] }} />
                </div>
                <span className="text-xs font-bold text-pine tabular-nums">{fill}%</span>
                <span className="sr-only">{s}</span>
              </div>
            )
          })}
        </div>
      </div>

      {sampleData ? (
        <Message
          title="No history for sample data"
          text="Sample bins don't have saved readings. Switch to a user with live data to see real history."
        />
      ) : status === 'loading' ? (
        <Message title="Loading history" text="Getting the saved readings for this bin." />
      ) : !hasData ? (
        <Message
          title={status === 'error' ? 'Can’t load history' : 'No readings yet'}
          text={
            status === 'error'
              ? 'The server isn’t responding. This page will fill in by itself once it’s back.'
              : `This bin hasn’t reported any readings yet. The levels above are its last known fill.${canExport ? ' To see it fill in, start the live sensor simulation in Editor tools.' : ''}`
          }
        />
      ) : (
        <>
          <div className={TILE}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-bold text-pine">Fill level over time</h2>
              {/* which compartment the chart shows */}
              <div className="inline-flex bg-ivory/80 rounded-full p-1" role="group" aria-label="Compartment">
                {STREAMS.map(s => (
                  <button
                    key={s}
                    onClick={() => pickStream(s)}
                    aria-pressed={s === shown}
                    disabled={windowed[s].length === 0}
                    className={`px-3.5 sm:px-4 min-h-9 rounded-full text-sm font-bold transition-colors disabled:opacity-40 ${s === shown ? 'text-ivory' : 'text-pine-muted hover:text-pine'}`}
                    style={s === shown ? { backgroundColor: STREAM_COLOR[s] } : undefined}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-start justify-between gap-3 mt-4">
              <div>
                <p className="flex items-baseline gap-1.5">
                  <span className="text-5xl font-bold text-pine tabular-nums">{active ? Math.round(active.pct) : '–'}</span>
                  <span className="text-sm text-pine-muted">% full</span>
                </p>
                <p className="text-xs text-pine-muted mt-1">
                  {active ? (hoverT === null ? `Latest, ${fmtTime(active.t, 0)}` : fmtTime(active.t, 0)) : ''}
                </p>
              </div>
              {active && (
                <span className={`inline-flex items-center gap-1.5 rounded-full pl-2.5 pr-3 py-1 text-xs font-bold ${STATUS_PILL[statusOf(active.pct)]}`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${STATUS_DOT[statusOf(active.pct)]}`} />
                  {STATUS_LABEL[statusOf(active.pct)]}
                </span>
              )}
            </div>

            <div className="mt-2 -mx-1">
              {drawn.length > 0 && (
                <FillChart points={drawn} color={STREAM_COLOR[shown]} label={shown} hoverT={hoverT} onHover={setHoverT} />
              )}
            </div>

            {/* average, lowest, highest for the range */}
            <div className="grid grid-cols-3 gap-2 sm:gap-3 mt-3">
              {stats.map(s => (
                <div key={s.label} className="rounded-2xl bg-ivory/75 px-3 sm:px-4 py-3">
                  <p className="text-xs font-semibold text-pine-muted">{s.label}</p>
                  <p className="text-2xl font-bold text-pine tabular-nums mt-0.5">{Math.round(s.value)}<span className="text-xs font-semibold text-pine-muted ml-0.5">%</span></p>
                </div>
              ))}
            </div>

            {/* time range */}
            <div className="flex justify-center mt-5">
              <div className="inline-flex flex-wrap justify-center bg-ivory/80 rounded-full p-1" role="group" aria-label="Time range">
                {RANGES.map(r => (
                  <button
                    key={r.key}
                    onClick={() => { setRange(r.key); setHoverT(null) }}
                    aria-pressed={range === r.key}
                    className={`px-4 min-h-10 rounded-full text-sm font-bold transition-colors ${range === r.key ? 'bg-pine text-ivory' : 'text-pine-muted hover:text-pine'}`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* newest readings for all three compartments, also the text version of the chart */}
          <div className={TILE}>
            <div className="flex items-center justify-between gap-3 mb-2">
              <h2 className="text-lg font-bold text-pine">Latest readings</h2>
              {/* editors only, viewers just see the table */}
              {canExport && (
                <ExportButton onClick={exportCsv} disabled={rows.length === 0} title="Download every reading in this time range as a spreadsheet (CSV)" />
              )}
            </div>
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-[0.08em] text-pine-muted">
                  <th className="font-bold py-2 pr-2">Time</th>
                  {STREAMS.map(s => <th key={s} className="font-bold py-2 px-2 text-right sm:text-left">{s}</th>)}
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, 8).map(r => (
                  <tr key={r.t} className="border-t border-pine/[0.07]">
                    <td className="py-2.5 pr-2 font-semibold text-pine tabular-nums whitespace-nowrap">{fmtTime(r.t, span)}</td>
                    {STREAMS.map(s => {
                      const p = r.values[s]
                      const ink = !p ? 'text-pine-muted' : { ok: 'text-status-ok-ink', warn: 'text-status-warn-ink', critical: 'text-status-critical-ink' }[statusOf(p.pct)]
                      return <td key={s} className={`py-2.5 px-2 font-bold tabular-nums text-right sm:text-left ${ink}`}>{p ? `${Math.round(p.pct)}%` : '–'}</td>
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      </div>
    </>
  )
}
