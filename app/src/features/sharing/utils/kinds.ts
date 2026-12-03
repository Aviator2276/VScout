import { SHARE_KINDS } from "@/lib/contracts/sharing"
import type { ShareKind } from "@/lib/contracts/sharing"

export const KIND_LABELS: Record<ShareKind, string> = {
  scoutEntry: "Match Scouting",
  pitScouting: "Pit Scouting",
  postScouting: "Post-Match Notes",
  comment: "Comments",
}

/** "All Data", "Match Scouting", "Match Scouting and Comments", "A, B and C" */
export function kindsLabel(kinds: ReadonlyArray<ShareKind>): string {
  if (SHARE_KINDS.every((k) => kinds.includes(k))) return "All Data"
  const names = SHARE_KINDS.filter((k) => kinds.includes(k)).map(
    (k) => KIND_LABELS[k]
  )
  if (names.length <= 1) return names[0] ?? ""
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`
}
