// The Home `pitMap` widget (features/home.md, features/pit-map.md "Home widget"): the themed map
// at fit with pit status colors and our pit highlighted. The title opens the full Pit Map.
import { WidgetCard } from "@/components/grid/widget-card"
import { StaleNote } from "@/components/sync/sync-badge"
import { useNow } from "@/hooks/use-now"
import { useOnline } from "@/hooks/use-online"
import { useOurTeam } from "@/hooks/use-our-team"
import type { WidgetProps } from "@/types/widget"
import { usePitMap } from "../api/get-pit-map"
import { usePitProgress, useTeamNames } from "../api/get-pit-progress"
import { pitModel } from "../utils/pit-map-model"
import { PitMapCanvas } from "./pit-map-canvas"
import { PitMapStates } from "./pit-map-states"

export const PIT_MAP_HREF = "/teams/pit-map"

export function PitMapWidget({ eventKey }: WidgetProps) {
  const now = useNow(60_000)
  const state = usePitMap(eventKey, now)
  const progress = usePitProgress(eventKey)
  const names = useTeamNames(eventKey)
  const ourTeam = useOurTeam()
  const online = useOnline()
  return (
    <WidgetCard title="Pit Map" href={PIT_MAP_HREF}>
      {state.status !== "success" ? (
        <PitMapStates state={state} size="inline" />
      ) : (
        <figure className="flex h-full min-h-0 flex-col gap-1">
          <div className="relative min-h-0 flex-1">
            <PitMapCanvas
              model={pitModel(state.map)}
              progress={progress}
              names={names}
              ourTeam={ourTeam}
              className="absolute inset-0"
            />
          </div>
          {state.stale ? (
            <StaleNote
              updatedAt={state.fetchedAt}
              offline={!online}
              now={now}
            />
          ) : null}
        </figure>
      )}
    </WidgetCard>
  )
}
