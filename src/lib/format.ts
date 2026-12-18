const relativeFormatter = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })

const dateTimeFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
})

const timeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

const UNITS: ReadonlyArray<[Intl.RelativeTimeFormatUnit, number]> = [
  ['year', 31_536_000_000],
  ['month', 2_592_000_000],
  ['week', 604_800_000],
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
]

export function formatRelativeTime(isoDate: string, now: number = Date.now()): string {
  const timestamp = new Date(isoDate).getTime()
  if (Number.isNaN(timestamp)) return 'Unknown time'

  const diff = timestamp - now
  if (Math.abs(diff) < 60_000) return 'just now'

  for (const [unit, milliseconds] of UNITS) {
    if (Math.abs(diff) >= milliseconds) {
      return relativeFormatter.format(Math.round(diff / milliseconds), unit)
    }
  }

  return 'just now'
}

export function formatDateTime(isoDate: string): string {
  const timestamp = new Date(isoDate).getTime()
  if (Number.isNaN(timestamp)) return 'Unknown time'
  return dateTimeFormatter.format(timestamp)
}

export function formatTime(isoDate: string): string {
  const timestamp = new Date(isoDate).getTime()
  if (Number.isNaN(timestamp)) return '—'
  return timeFormatter.format(timestamp)
}

export function formatDuration(durationMs?: number): string {
  if (durationMs === undefined) return ''
  if (durationMs < 1000) return `${durationMs} ms`
  return `${(durationMs / 1000).toFixed(1)} s`
}
