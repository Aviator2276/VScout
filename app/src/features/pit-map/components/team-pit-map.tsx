// The team page's pit map (features/pit-map.md "Team page"): the whole map at fit with this team's
// pit outlined and the rest dimmed, so you can see where to walk. Tapping opens the full map centered
// on the team. Renders nothing when the event has no map or the team has no pit on it: a team page
// shouldn't carry an empty card.
import { use, useMemo } from "react"
import { ChevronRight } from "@/components/icons/icon"
import { ListLinkContext } from "@/components/list/list"
import { useNow } from "@/hooks/use-now"
import { usePitMap } from "../api/get-pit-map"
import { usePitProgress, useTeamNames } from "../api/get-pit-progress"
import { pitModel } from "../utils/pit-map-model"
import { PitMapCanvas } from "./pit-map-canvas"

export function TeamPitMap({
  eventKey,
  teamNumber,
  href,
}: {
  eventKey: string
  teamNumber: number
  /** the full map centered on this team */
  href: string
}) {
  const now = useNow(60_000)
  const state = usePitMap(eventKey, now)
  const progress = usePitProgress(eventKey)
  const names = useTeamNames(eventKey)
  const renderLink = use(ListLinkContext)
  const model = useMemo(
    () => (state.status === "success" ? pitModel(state.map) : null),
    [state]
  )
  const slot = model?.slots.find((s) => s.teamNumber === teamNumber)
  if (!model || !slot) return null
  const title = slot.address ? `Pit ${slot.address}` : "Pit"
  return (
    <section aria-labelledby="team-pit-map" className="mt-6">
      <h2
        id="team-pit-map"
        className="mb-1.5 px-4 text-footnote text-muted-foreground uppercase"
      >
        Pit Map
      </h2>
      {renderLink({
        href,
        className:
          "group flex flex-col gap-2 rounded-[22px] bg-card p-3 shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring active:opacity-80",
        children: (
          <>
            <span className="flex items-center justify-between gap-2 px-1">
              <span className="font-heading text-headline">{title}</span>
              <span className="flex items-center gap-0.5 text-subhead text-primary">
                Open Map
                <ChevronRight aria-hidden size={18} />
              </span>
            </span>
            <span
              className="relative block w-full overflow-hidden rounded-2xl bg-surface-grouped"
              style={{
                aspectRatio: `${model.width} / ${model.height}`,
                maxHeight: "18rem",
              }}
            >
              {/* absolute: a percentage height doesn't resolve against an aspect-ratio box here */}
              <PitMapCanvas
                model={model}
                progress={progress}
                names={names}
                ourTeam={null}
                spotlight={teamNumber}
                className="absolute inset-0"
              />
            </span>
          </>
        ),
      })}
    </section>
  )
}
