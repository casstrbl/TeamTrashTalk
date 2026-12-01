import { useEffect } from 'react'
import { divIcon } from 'leaflet'
import { Circle, Marker } from 'react-leaflet'
import type { LiveLocation, UserLocation } from './useLiveLocation'
import { DEMO_SPOT, isOffCampus, metersFromCampus } from './useLiveLocation'
import { fmtDistance } from './geo'

// the "allow location?" sheet, the status pill, and the you-are-here dot on the maps

const PIN = 'M9 11a3 3 0 1 0 6 0a3 3 0 0 0 -6 0M17.657 16.657l-4.243 4.243a2 2 0 0 1 -2.827 0l-4.244 -4.243a8 8 0 1 1 11.314 0z'
const LOCK = 'M5 13a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v6a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2zM11 16a1 1 0 1 0 2 0a1 1 0 0 0 -2 0M8 11v-4a4 4 0 1 1 8 0v4'
const NAV = 'M12 2l7 19l-7 -4l-7 4z'

function Svg({ d, size = 20 }: { d: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
      <path d={d} />
    </svg>
  )
}

// asked before the browser's own prompt, so people know why and what happens to it.
// closes itself once location comes on
export function LocationModal({ location, reason, onClose }: {
  location: LiveLocation
  reason: string // finishes "turn on location to ..."
  onClose: () => void
}) {
  const { status, error } = location

  useEffect(() => {
    if (status === 'on') onClose()
  }, [status, onClose])

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const primary = 'w-full min-h-12 rounded-full bg-pine text-ivory text-[15px] font-bold hover:bg-forest-light transition-colors disabled:opacity-60'
  const secondary = 'w-full min-h-11 rounded-full bg-teal-soft text-teal text-sm font-bold hover:bg-teal/20 transition-colors'
  const quiet = 'w-full min-h-11 rounded-full text-sm font-bold text-pine-muted hover:text-pine transition-colors'

  return (
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center p-4 bg-forest/30 backdrop-blur-md animate-fade-in motion-reduce:animate-none" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="loc-title"
        className="glass-blur bg-white/90! rounded-[28px] shadow-2xl max-w-sm w-full p-6 animate-pop-in motion-reduce:animate-none"
        onClick={e => e.stopPropagation()}
      >
        <span className="mx-auto mb-4 w-14 h-14 rounded-full bg-teal-soft text-teal flex items-center justify-center">
          <Svg d={status === 'denied' ? LOCK : PIN} size={26} />
        </span>

        {(status === 'off' || status === 'error') && (
          <>
            <h2 id="loc-title" className="text-xl font-bold text-pine text-center">Use your location?</h2>
            <p className="text-sm text-pine-muted text-center mt-2">Turn on location to {reason}.</p>
            <ul className="mt-4 space-y-2 text-[13px] font-medium text-pine">
              <li className="flex gap-2"><span className="text-teal">•</span>It stays on this device. It’s never sent to our server or saved.</li>
              <li className="flex gap-2"><span className="text-teal">•</span>Your browser will ask next. Tap <b>Allow</b>.</li>
              <li className="flex gap-2"><span className="text-teal">•</span>You can turn it off any time.</li>
            </ul>
            {error && <p className="mt-4 text-[13px] font-semibold text-status-critical-ink bg-critical-soft rounded-2xl px-3.5 py-2.5">{error}</p>}
            <div className="mt-5 space-y-2">
              <button className={primary} onClick={location.start}>{status === 'error' ? 'Try again' : 'Allow location'}</button>
              <button className={secondary} onClick={location.pickDemoSpot}>Not on campus? Use a demo spot</button>
              <button className={quiet} onClick={onClose}>Not now</button>
            </div>
          </>
        )}

        {status === 'asking' && (
          <>
            <h2 id="loc-title" className="text-xl font-bold text-pine text-center">Finding you…</h2>
            <p className="text-sm text-pine-muted text-center mt-2">If your browser asks, tap <b>Allow</b>.</p>
            <div className="mx-auto mt-5 w-8 h-8 rounded-full border-[3px] border-teal/20 border-t-teal animate-spin motion-reduce:animate-none" aria-hidden="true" />
            <div className="mt-5"><button className={quiet} onClick={() => { location.stop(); onClose() }}>Cancel</button></div>
          </>
        )}

        {status === 'denied' && (
          <>
            <h2 id="loc-title" className="text-xl font-bold text-pine text-center">Location is blocked</h2>
            <p className="text-sm text-pine-muted text-center mt-2">Your browser said no for this site. To turn it back on:</p>
            <ul className="mt-4 space-y-2.5 text-[13px] font-medium text-pine">
              <li><b>iPad / iPhone (Safari):</b> tap <b>aA</b> in the address bar, then <b>Website Settings</b>, then <b>Location: Allow</b>. If it’s still off, check Settings, Privacy &amp; Security, Location Services, Safari Websites.</li>
              <li><b>Android (Chrome):</b> tap the icon left of the address, then <b>Permissions</b>, then <b>Location</b>.</li>
              <li><b>Computer:</b> click the icon left of the address and allow Location, then reload.</li>
            </ul>
            <div className="mt-5 space-y-2">
              <button className={primary} onClick={location.start}>I turned it on, try again</button>
              <button className={secondary} onClick={location.pickDemoSpot}>Use a demo spot instead</button>
              <button className={quiet} onClick={onClose}>Close</button>
            </div>
          </>
        )}

        {status === 'unsupported' && (
          <>
            <h2 id="loc-title" className="text-xl font-bold text-pine text-center">Location isn’t available here</h2>
            <p className="text-sm text-pine-muted text-center mt-2">This browser can’t share location with this page. Location needs a secure (https) link, like the live site.</p>
            <div className="mt-5 space-y-2">
              <button className={secondary} onClick={location.pickDemoSpot}>Use a demo spot instead</button>
              <button className={quiet} onClick={onClose}>Close</button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

// small pill that says location is on (and how sure it is), with a way to turn it off.
// warns when the fix is off campus, since every distance would be miles
export function LocationPill({ location, onAsk }: { location: LiveLocation; onAsk: () => void }) {
  const pos = location.position
  if (location.status !== 'on' || !pos) {
    return (
      <button onClick={onAsk} className="inline-flex items-center gap-1.5 glass rounded-full pl-3 pr-4 min-h-11 text-[13px] font-bold text-teal hover:bg-white/80 transition-colors">
        <Svg d={NAV} size={15} />
        {location.status === 'asking' ? 'Finding you…' : 'Use my location'}
      </button>
    )
  }
  const off = pos.source === 'gps' && isOffCampus(pos)
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className={`inline-flex items-center gap-1.5 rounded-full pl-3 pr-1 min-h-11 text-[13px] font-bold ${off ? 'bg-warn-soft text-status-warn-ink' : 'bg-teal-soft text-teal'}`}>
        <span className="relative flex w-2.5 h-2.5">
          <span className="absolute inset-0 rounded-full bg-teal opacity-60 animate-ping motion-reduce:animate-none" />
          <span className="relative w-2.5 h-2.5 rounded-full bg-teal" />
        </span>
        {pos.source === 'demo'
          ? DEMO_SPOT.label
          : off ? `${fmtDistance(metersFromCampus(pos))} from campus` : `Location on · ±${fmtDistance(pos.accuracy)}`}
        <button onClick={location.stop} aria-label="Turn off location" className="ml-1 w-8 h-8 rounded-full flex items-center justify-center hover:bg-white/60 transition-colors">✕</button>
      </span>
      {off && (
        <button onClick={location.pickDemoSpot} className="text-[13px] font-bold text-teal underline-offset-2 hover:underline min-h-11 px-1">
          Use a campus demo spot
        </button>
      )}
    </span>
  )
}

// you-are-here: a teal dot with a soft pulse, inside a circle showing how accurate the fix is
const YOU_ICON = divIcon({
  className: '',
  iconSize: [44, 44],
  iconAnchor: [22, 22],
  html: '<div class="w-full h-full flex items-center justify-center"><span class="you-dot"></span></div>',
})

export function UserLocationLayer({ pos }: { pos: UserLocation | null }) {
  if (!pos) return null
  return (
    <>
      {pos.accuracy > 12 && pos.accuracy < 1000 && (
        <Circle
          center={[pos.lat, pos.lng]}
          radius={pos.accuracy}
          interactive={false}
          pathOptions={{ color: '#1B5B65', weight: 1, opacity: 0.4, fillColor: '#1B5B65', fillOpacity: 0.1 }}
        />
      )}
      <Marker
        position={[pos.lat, pos.lng]}
        icon={YOU_ICON}
        zIndexOffset={2000}
        interactive={false}
        keyboard={false}
        title={pos.source === 'demo' ? 'Demo spot' : 'You are here'}
      />
    </>
  )
}
