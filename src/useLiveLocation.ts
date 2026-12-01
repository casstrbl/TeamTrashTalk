import { useCallback, useEffect, useRef, useState } from 'react'
import { metersBetween } from './geo'

// the signed-in person's live location, for "near me" and walking routes.
// it only starts after they tap "allow" (the browser then shows its own permission prompt),
// it stays in this browser (never sent to the server or saved), and it stops on log out.
// the client tests from off campus, so there's also a demo spot on the library quad

export type LocationStatus = 'off' | 'asking' | 'on' | 'denied' | 'unsupported' | 'error'

export interface UserLocation {
  lat: number
  lng: number
  accuracy: number // meters, radius of the "somewhere in here" circle
  source: 'gps' | 'demo'
  at: number // when the fix came in (ms)
}

export interface LiveLocation {
  status: LocationStatus
  position: UserLocation | null
  error: string | null
  start: () => void // call from a tap: browsers only prompt from a user action
  stop: () => void
  pickDemoSpot: () => void
}

// on the library quad, the middle of campus and the line between zone a and zone b
export const DEMO_SPOT = { lat: 38.55935, lng: -121.4233, label: 'Library Quad (demo spot)' }
const CAMPUS_CENTER = { lat: 38.5607, lng: -121.4241 }
// further than this from the middle of campus counts as off campus
const OFF_CAMPUS_M = 2500

// remembers the choice so a reload picks back up: 'gps' only resumes if the browser
// still says granted, so a reload never pops a surprise prompt
const STORE_KEY = 'tt-location'

function remembered(): 'gps' | 'demo' | null {
  try {
    const v = localStorage.getItem(STORE_KEY)
    return v === 'gps' || v === 'demo' ? v : null
  } catch {
    return null
  }
}
function remember(v: 'gps' | 'demo' | null) {
  try {
    if (v) localStorage.setItem(STORE_KEY, v)
    else localStorage.removeItem(STORE_KEY)
  } catch {
    // storage blocked: location still works until the page reloads
  }
}

function canUseGps() {
  return typeof navigator !== 'undefined' && 'geolocation' in navigator && window.isSecureContext
}

export function isOffCampus(pos: { lat: number; lng: number } | null) {
  return !!pos && metersBetween(pos, CAMPUS_CENTER) > OFF_CAMPUS_M
}

export function metersFromCampus(pos: { lat: number; lng: number }) {
  return metersBetween(pos, CAMPUS_CENTER)
}

export function useLiveLocation(): LiveLocation {
  const [status, setStatus] = useState<LocationStatus>(() => (canUseGps() ? 'off' : 'unsupported'))
  const [position, setPosition] = useState<UserLocation | null>(null)
  const [error, setError] = useState<string | null>(null)
  const watchId = useRef<number | null>(null)
  const hasFix = useRef(false)

  const clearWatch = useCallback(() => {
    if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current)
    watchId.current = null
  }, [])

  const start = useCallback(() => {
    if (!canUseGps()) {
      setStatus('unsupported')
      return
    }
    clearWatch()
    hasFix.current = false
    setError(null)
    setStatus('asking')
    watchId.current = navigator.geolocation.watchPosition(
      p => {
        hasFix.current = true
        setPosition({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, source: 'gps', at: p.timestamp })
        setStatus('on')
        setError(null)
        remember('gps')
      },
      err => {
        if (err.code === err.PERMISSION_DENIED) {
          clearWatch()
          setPosition(null)
          setStatus('denied')
          remember(null)
          return
        }
        // the watch keeps trying after a timeout or a lost signal, so only show it if
        // there's nothing on screen yet
        if (!hasFix.current) {
          setStatus('error')
          setError(err.code === err.TIMEOUT
            ? 'Finding you is taking a while. Try again, ideally outside or near a window.'
            : 'Your device couldn’t work out where you are. Check that location services are on, then try again.')
        }
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 },
    )
  }, [clearWatch])

  const stop = useCallback(() => {
    clearWatch()
    setPosition(null)
    setError(null)
    setStatus(canUseGps() ? 'off' : 'unsupported')
    remember(null)
  }, [clearWatch])

  const pickDemoSpot = useCallback(() => {
    clearWatch()
    setPosition({ lat: DEMO_SPOT.lat, lng: DEMO_SPOT.lng, accuracy: 8, source: 'demo', at: Date.now() })
    setError(null)
    setStatus('on')
    remember('demo')
  }, [clearWatch])

  // pick up where the last visit left off, without prompting
  useEffect(() => {
    const last = remembered()
    if (last === 'demo') {
      pickDemoSpot()
      return
    }
    if (last !== 'gps' || !canUseGps() || !navigator.permissions?.query) return
    let cancelled = false
    navigator.permissions.query({ name: 'geolocation' as PermissionName })
      .then(p => { if (!cancelled && p.state === 'granted') start() })
      .catch(() => {})
    return () => { cancelled = true }
  }, [start, pickDemoSpot])

  // if they block location in browser settings while it's on, say so instead of going stale
  useEffect(() => {
    if (!canUseGps() || !navigator.permissions?.query) return
    let perm: PermissionStatus | undefined
    const onChange = () => {
      if (perm?.state === 'denied' && watchId.current !== null) {
        clearWatch()
        setPosition(null)
        setStatus('denied')
        remember(null)
      }
    }
    navigator.permissions.query({ name: 'geolocation' as PermissionName })
      .then(p => { perm = p; p.addEventListener('change', onChange) })
      .catch(() => {})
    return () => { perm?.removeEventListener('change', onChange) }
  }, [clearWatch])

  useEffect(() => clearWatch, [clearWatch])

  return { status, position, error, start, stop, pickDemoSpot }
}
