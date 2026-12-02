const minuteMs = 60_000
const hourMs = 60 * minuteMs
const dayMs = 24 * hourMs
const radians = Math.PI / 180

/** Estimates sunset on the specified local date. Uses NOAA General Solar Position Calculations. */
export function eveningPhotoWindow(date: string, latitude: number, longitude: number) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(latitude) || !Number.isFinite(longitude) ||
      Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null

  const midnight = new Date(`${date}T00:00:00Z`)
  if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== date) return null
  const year = midnight.getUTCFullYear()
  const firstDay = Date.parse(`${date.slice(0, 4)}-01-01T00:00:00Z`)
  const yearLength = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 366 : 365
  const gamma = (2 * Math.PI / yearLength) * ((midnight.getTime() - firstDay) / dayMs)

  // https://gml.noaa.gov/grad/solcalc/solareqns.PDF
  const eqTime = 229.18 * (0.000075 + 0.001868 * Math.cos(gamma) - 0.032077 * Math.sin(gamma)
    - 0.014615 * Math.cos(2 * gamma) - 0.040849 * Math.sin(2 * gamma))
  const declination = 0.006918 - 0.399912 * Math.cos(gamma) + 0.070257 * Math.sin(gamma)
    - 0.006758 * Math.cos(2 * gamma) + 0.000907 * Math.sin(2 * gamma)
    - 0.002697 * Math.cos(3 * gamma) + 0.00148 * Math.sin(3 * gamma)
  const angle = latitude * radians
  const cosine = (Math.cos(90.833 * radians) - Math.sin(angle) * Math.sin(declination)) /
    (Math.cos(angle) * Math.cos(declination))
  if (cosine < -1 || cosine > 1) return null

  const sunsetMinutes = Math.round(720 - 4 * longitude - eqTime + 4 * Math.acos(cosine) / radians)
  const sunset = midnight.getTime() + sunsetMinutes * minuteMs
  return { start: sunset - hourMs, sunset }
}
