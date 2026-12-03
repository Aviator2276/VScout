// Which team this device is talking to (features/multi-team.md MT-6, MT-15). One server can host
// several teams; each team gets its own IndexedDB so records never mix. The team comes from, first
// match wins: the host (team<number>.<domain>), the team picked on the sign-in screen, the team of
// the last session. Switching team reloads the app: the runtime holds one database for its life.
import { setTopicRoot } from "@/lib/mqtt/topics"

/** the single-team database name; the first team that signs in on this device keeps it */
export const LEGACY_DB_NAME = "vscout2"
const SELECTED = "vscout.team"
const CLAIM = "vscout.teamDb"
const ROOT = "vscout.mqttRoot."
const TEAM_HOST = /^team(\d{1,5})\./i

export interface StorageLike {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
}

function storage(): StorageLike | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage
  } catch {
    return null // blocked site data
  }
}

function readNumber(s: StorageLike | null, key: string): number | null {
  const raw = s?.getItem(key)
  if (raw === null || raw === undefined || !/^\d{1,5}$/.test(raw)) return null
  return Number(raw)
}

/** `team2276.vscout.app` → 2276; anything else → null */
export function teamFromHost(host: string): number | null {
  const m = TEAM_HOST.exec(host)
  return m ? Number(m[1]) : null
}

function currentHost(): string {
  return typeof location === "undefined" ? "" : location.hostname
}

/** The team fixed by the address bar; the sign-in screen hides its picker when set. */
export function hostTeam(host = currentHost()): number | null {
  return teamFromHost(host)
}

/** The team requests go to, or null when this device hasn't picked one (the server's default). */
export function activeTeam(s = storage(), host = currentHost()): number | null {
  return teamFromHost(host) ?? readNumber(s, SELECTED)
}

/** Saves the choice; the caller reloads so the runtime opens that team's database. */
export function selectTeam(team: number, s = storage()): void {
  s?.setItem(SELECTED, String(team))
}

/**
 * The IndexedDB name for a team. The single-team database belongs to the first team that uses
 * it on this device, so an existing install keeps its data; every other team gets its own.
 */
export function dbNameFor(team: number | null, s = storage()): string {
  if (team === null) return LEGACY_DB_NAME
  const claimed = readNumber(s, CLAIM)
  if (claimed === null) {
    s?.setItem(CLAIM, String(team))
    return LEGACY_DB_NAME
  }
  return claimed === team ? LEGACY_DB_NAME : `${LEGACY_DB_NAME}-t${team}`
}

/** The MQTT topic root the server gave this team ("vscout/" or "vscout/t/<team>/"). */
export function storedTopicRoot(team: number | null, s = storage()): string {
  return (team !== null && s?.getItem(`${ROOT}${team}`)) || "vscout/"
}

/**
 * A session names its team. A device that hadn't picked one adopts it (and so keeps using the
 * single-team database for it); the topic root is remembered for the next launch.
 */
export function adoptSessionTeam(
  team: number | null,
  topicRoot: string | null,
  s = storage()
): void {
  if (team !== null && activeTeam(s) === null) {
    selectTeam(team, s)
    if (readNumber(s, CLAIM) === null) s?.setItem(CLAIM, String(team))
  }
  if (topicRoot) {
    setTopicRoot(topicRoot)
    if (team !== null) s?.setItem(`${ROOT}${team}`, topicRoot)
  }
}

/** Applies the stored topic root before MQTT starts. */
export function initTeam(s = storage()): void {
  setTopicRoot(storedTopicRoot(activeTeam(s), s))
}

/** "2276 · Robo Rams", or "Team 2276" when the name adds nothing */
export function teamLabel(t: { number: number; name: string }): string {
  return t.name && t.name !== `Team ${t.number}`
    ? `${t.number} · ${t.name}`
    : `Team ${t.number}`
}
