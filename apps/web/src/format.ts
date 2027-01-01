export interface FormattedValue {
  num: string
  unit: string
}

const NBSP = '\u00A0'

export function exposureParts(us: number): FormattedValue {
  if (us >= 1e6) return { num: (us / 1e6).toFixed(2), unit: 's' }
  if (us >= 1000) return { num: (us / 1000).toFixed(us >= 10000 ? 1 : 2), unit: 'ms' }
  return { num: us.toFixed(0), unit: 'µs' }
}

export function formatExposure(us: number): string {
  const { num, unit } = exposureParts(us)
  return `${num}${NBSP}${unit}`
}

/** Parse an exposure string (`µs`, `ms`, `s`, or bare number in the current display unit) into µs. */
export function parseExposureUs(raw: string, currentUs: number): number | null {
  const m = raw.trim().match(/^([+-]?\d*\.?\d+)\s*(µs|μs|us|ms|s)?$/i)
  if (!m) return null
  const n = Number(m[1])
  if (!Number.isFinite(n)) return null
  const u = (m[2] ?? '').toLowerCase()
  if (u === 's') return n * 1e6
  if (u === 'ms') return n * 1000
  if (u === 'µs' || u === 'μs' || u === 'us') return n
  const fallbackUnit = exposureParts(currentUs).unit
  if (fallbackUnit === 's') return n * 1e6
  if (fallbackUnit === 'ms') return n * 1000
  return n
}

export function bytesParts(n: number): FormattedValue {
  if (n >= 1e12) return { num: (n / 1e12).toFixed(1), unit: 'TB' }
  if (n >= 1e9) return { num: (n / 1e9).toFixed(1), unit: 'GB' }
  if (n >= 1e6) return { num: (n / 1e6).toFixed(1), unit: 'MB' }
  if (n >= 1e3) return { num: (n / 1e3).toFixed(0), unit: 'kB' }
  return { num: String(Math.round(n)), unit: 'B' }
}

export function formatBytes(n: number): string {
  const { num, unit } = bytesParts(n)
  return `${num}${NBSP}${unit}`
}

export function bitrateParts(kbps: number): FormattedValue {
  if (kbps >= 1000) return { num: (kbps / 1000).toFixed(1), unit: 'Mb/s' }
  return { num: Math.round(kbps).toFixed(0), unit: 'kb/s' }
}

export function formatBitrate(kbps: number): string {
  const { num, unit } = bitrateParts(kbps)
  return `${num}${NBSP}${unit}`
}

export function parseBitrateKbps(raw: string, currentKbps: number): number | null {
  const m = raw.trim().match(/^([+-]?\d*\.?\d+)\s*(mb\/s|mbps|m|kb\/s|kbps|k)?$/i)
  if (!m) return null
  const n = Number(m[1])
  if (!Number.isFinite(n)) return null
  const u = (m[2] ?? '').toLowerCase()
  if (u.startsWith('m')) return n * 1000
  if (u.startsWith('k')) return n
  return currentKbps >= 1000 ? n * 1000 : n
}

export function intervalParts(seconds: number): FormattedValue {
  if (seconds >= 60) return { num: (seconds / 60).toFixed(1), unit: 'min' }
  return { num: seconds.toFixed(1), unit: 's' }
}

export function formatInterval(seconds: number): string {
  const { num, unit } = intervalParts(seconds)
  return `${num}${NBSP}${unit}`
}

export function parseIntervalSeconds(raw: string, currentSeconds: number): number | null {
  const m = raw.trim().match(/^([+-]?\d*\.?\d+)\s*(min|m|s|sec)?$/i)
  if (!m) return null
  const n = Number(m[1])
  if (!Number.isFinite(n)) return null
  const u = (m[2] ?? '').toLowerCase()
  if (u === 'min' || u === 'm') return n * 60
  if (u === 's' || u === 'sec') return n
  return currentSeconds >= 60 ? n * 60 : n
}

export function parsePercentFraction(raw: string): number | null {
  const m = raw.trim().match(/^([+-]?\d*\.?\d+)\s*%?$/)
  if (!m) return null
  const n = Number(m[1])
  return Number.isFinite(n) ? n / 100 : null
}

/** `m:ss`, or `h:mm:ss`. */
export function formatDuration(s: number): string {
  const t = Math.max(0, Math.floor(s))
  const hms = [Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60]
  return (hms[0] ? `${hms[0]}:` : '') + hms.slice(1).map((v) => String(v).padStart(2, '0')).join(':')
}

function toDate(value: string | number): Date | null {
  const d = typeof value === 'number' ? new Date(value * 1000) : new Date(value)
  return Number.isNaN(d.getTime()) ? null : d
}

/** Concise local date and time for display. */
export function formatLocalTime(value: string | number): string {
  const d = toDate(value)
  if (!d) return String(value)
  const now = new Date()
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  if (sameDay) {
    return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' })
  }
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

/** Unambiguous UTC timestamp (`YYYY-MM-DD HH:MM:SS UTC`). */
export function formatUtcTime(value: string | number): string {
  const d = toDate(value)
  if (!d) return String(value)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}${NBSP}UTC`
}
