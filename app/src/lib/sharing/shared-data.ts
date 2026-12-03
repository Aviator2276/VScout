import type { VScoutDB } from "@/lib/db/schema"

/**
 * Data other teams share with this one (features/sharing.md). Copies carry `sourceTeam` and are
 * read-only. Members see them only after turning on "Show Data From Other Teams" (SH-8), never
 * from a team an admin hid (SH-7), and never an entry an admin hid.
 */
export interface SharedPrefs {
  show: boolean
  hiddenTeams: ReadonlySet<number>
}

export const HIDE_SHARED: SharedPrefs = { show: false, hiddenTeams: new Set() }

type Shareable = {
  sourceTeam?: number | undefined
  sharedHidden?: boolean | undefined
}

export const isShared = (r: Shareable): boolean => r.sourceTeam !== undefined

/** Reads the switch and the hidden teams; inside a live query. */
export async function loadSharedPrefs(db: VScoutDB): Promise<SharedPrefs> {
  const session = await db.session.get("current")
  if (!session || session.role === "guest") return HIDE_SHARED
  const [settings, team] = await Promise.all([
    db.userSettings.get(session.userId),
    db.teamSettings.get("team"),
  ])
  return {
    show: settings?.showSharedData === true,
    hiddenTeams: new Set(team?.sharingHiddenTeams ?? []),
  }
}

/** Our records plus the shared copies this person may see. */
export function visibleShared<T extends Shareable>(
  rows: ReadonlyArray<T>,
  prefs: SharedPrefs
): T[] {
  return rows.filter(
    (r) =>
      r.sourceTeam === undefined ||
      (prefs.show && !r.sharedHidden && !prefs.hiddenTeams.has(r.sourceTeam))
  )
}

/** Only our own team's records (progress, flags, export, moderation). */
export function ownOnly<T extends Shareable>(rows: ReadonlyArray<T>): T[] {
  return rows.filter((r) => r.sourceTeam === undefined)
}

/**
 * Visible rows where ours wins: a shared copy fills a gap only when no record of ours has the same
 * key (SH-6). Two shared copies for one key both stay.
 */
export function oursWins<T extends Shareable>(
  rows: ReadonlyArray<T>,
  prefs: SharedPrefs,
  key: (r: T) => string
): T[] {
  const shown = visibleShared(rows, prefs)
  const ours = new Set(shown.filter((r) => !isShared(r)).map(key))
  return shown.filter((r) => !isShared(r) || !ours.has(key(r)))
}

export const entryKey = (r: { matchKey: string; teamNumber: number }) =>
  `${r.matchKey}|${r.teamNumber}`
export const teamKey = (r: { teamNumber: number }) => String(r.teamNumber)

/** "Team 1234 · Mentor" */
export function sharedLabel(r: {
  sourceTeam?: number | undefined
  sourceLabel?: string | undefined
}): string | null {
  if (r.sourceTeam === undefined) return null
  return r.sourceLabel
    ? `Team ${r.sourceTeam} · ${r.sourceLabel}`
    : `Team ${r.sourceTeam}`
}
