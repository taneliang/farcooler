/// A row's age as the Board's column says it: `glacier_board::age`'s steps
/// (crates/client), here because a row draws on every minute and a call over
/// the bridge is asynchronous. ov-1945's plan item 5 (uniffi) makes it the
/// core's again.
export function age(at: number, now = Date.now()): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000)
  if (minutes === 0) return 'now'
  if (minutes < 60) return `${minutes}m`
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`
  if (minutes < 20160) return `${Math.floor(minutes / 1440)}d`
  if (minutes < 525_600) return `${Math.floor(minutes / 10_080)}w`
  return `${Math.floor(minutes / 525_600)}y`
}
