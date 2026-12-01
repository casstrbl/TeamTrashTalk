// distance and walking-time helpers, shared by "near me" and the route planner.
// everything here runs in the browser, so it keeps working offline

export interface LatLng {
  lat: number
  lng: number
}

const EARTH_M = 6_371_000

// straight-line meters between two points (haversine)
export function metersBetween(a: LatLng, b: LatLng) {
  const rad = Math.PI / 180
  const dLat = (b.lat - a.lat) * rad
  const dLng = (b.lng - a.lng) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)))
}

// campus paths bend around buildings, so a straight line undersells the real walk by about a quarter
export const PATH_FACTOR = 1.25
// an easy walking pace pushing a cart, about 2.9 mph
export const WALK_MPS = 1.3

// straight line -> estimated walking meters
export function walkMeters(a: LatLng, b: LatLng) {
  return metersBetween(a, b) * PATH_FACTOR
}

export function walkMinutes(meters: number) {
  return meters / WALK_MPS / 60
}

// us units: feet up close, miles further out ("450 ft", "0.4 mi", "12 mi")
export function fmtDistance(meters: number) {
  const feet = meters * 3.28084
  if (feet < 1000) return `${Math.max(10, Math.round(feet / 10) * 10)} ft`
  const miles = meters / 1609.344
  return `${miles < 10 ? miles.toFixed(1) : Math.round(miles)} mi`
}

// "under 1 min", "12 min", "1 hr 5 min"
export function fmtMinutes(min: number) {
  if (min < 1) return 'under 1 min'
  const m = Math.round(min)
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  return m % 60 ? `${h} hr ${m % 60} min` : `${h} hr`
}

// total length of a line of points, in meters
export function lineMeters(points: LatLng[]) {
  let total = 0
  for (let i = 1; i < points.length; i++) total += metersBetween(points[i - 1], points[i])
  return total
}

// the point `meters` along a line of points (for the walker in the route preview)
export function pointAlong(points: LatLng[], meters: number): LatLng {
  if (points.length === 0) return { lat: 0, lng: 0 }
  let left = Math.max(0, meters)
  for (let i = 1; i < points.length; i++) {
    const seg = metersBetween(points[i - 1], points[i])
    if (left <= seg && seg > 0) {
      const t = left / seg
      return {
        lat: points[i - 1].lat + (points[i].lat - points[i - 1].lat) * t,
        lng: points[i - 1].lng + (points[i].lng - points[i - 1].lng) * t,
      }
    }
    left -= seg
  }
  return points[points.length - 1]
}
