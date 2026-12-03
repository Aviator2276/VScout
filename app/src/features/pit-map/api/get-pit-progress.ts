// What the pit map colors each pit by (features/pit-map.md "Data"): which teams have a pit-scouting
// record and which have a robot photo at this event, plus team names for search. Live from Dexie;
// a decoration, so it falls back to "nothing yet" rather than blocking the map.
import { ownOnly } from "@/lib/sharing/shared-data"
import { useDataRuntime } from "@/lib/db/react/data-runtime"
import { useLiveOr } from "@/lib/db/react/data-state-hooks"
import type { PitProgress } from "../utils/pit-map-model"

const NONE: PitProgress = { scouted: new Set(), photographed: new Set() }
const NO_NAMES: ReadonlyMap<number, string> = new Map()

export function usePitProgress(eventKey: string): PitProgress {
  const { db } = useDataRuntime()
  return useLiveOr(
    async () => {
      const [pits, photos] = await Promise.all([
        db.pitScouting.where("eventKey").equals(eventKey).toArray(),
        db.mediaAssets.where("eventKey").equals(eventKey).toArray(),
      ])
      return {
        scouted: new Set(ownOnly(pits).map((p) => p.teamNumber)),
        photographed: new Set(ownOnly(photos).map((p) => p.teamNumber)),
      }
    },
    [db, eventKey],
    NONE
  )
}

export function useTeamNames(eventKey: string): ReadonlyMap<number, string> {
  const { db } = useDataRuntime()
  return useLiveOr(
    async () => {
      const eventTeams = await db.eventTeams
        .where("eventKey")
        .equals(eventKey)
        .toArray()
      const teams = await db.teams.bulkGet(eventTeams.map((t) => t.teamNumber))
      return new Map(
        eventTeams.map((et, i) => [
          et.teamNumber,
          teams[i]?.nickname ?? `Team ${et.teamNumber}`,
        ])
      )
    },
    [db, eventKey],
    NO_NAMES
  )
}
