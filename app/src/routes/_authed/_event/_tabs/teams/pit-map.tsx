import { createFileRoute, useNavigate } from "@tanstack/react-router"
import { z } from "zod"
import { NavBackButton } from "@/components/layout/nav-back-button"
import { StackPage } from "@/components/layout/stack-page"
import { StaleNote } from "@/components/sync/sync-badge"
import { usePitMap } from "@/features/pit-map/api/get-pit-map"
import {
  usePitProgress,
  useTeamNames,
} from "@/features/pit-map/api/get-pit-progress"
import { PitMapExplorer } from "@/features/pit-map/components/pit-map-explorer"
import { PitMapStates } from "@/features/pit-map/components/pit-map-states"
import { useNow } from "@/hooks/use-now"
import { useOnline } from "@/hooks/use-online"
import { useOurTeam } from "@/hooks/use-our-team"
import { can } from "@/lib/authorization"

export const Route = createFileRoute("/_authed/_event/_tabs/teams/pit-map")({
  validateSearch: z.object({
    team: z.coerce.number().int().positive().optional().catch(undefined),
    show: z.enum(["todo", "done"]).optional().catch(undefined),
  }),
  component: PitMapRoute,
})

function PitMapRoute() {
  const { event, session } = Route.useRouteContext()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const go = useNavigate()
  const now = useNow(60_000)
  const online = useOnline()
  const state = usePitMap(event.key, now)
  const progress = usePitProgress(event.key)
  const names = useTeamNames(event.key)
  const ourTeam = useOurTeam()
  return (
    <StackPage
      title="Pit Map"
      titleMode="inline"
      leading={<NavBackButton parentHref="/teams" label="Teams" />}
    >
      {state.status !== "success" ? (
        <PitMapStates state={state} size="page" />
      ) : (
        <>
          <PitMapExplorer
            map={state.map}
            progress={progress}
            names={names}
            ourTeam={ourTeam}
            focusTeam={search.team ?? null}
            filter={search.show ?? "all"}
            onFilterChange={(f) =>
              void navigate({
                search: (prev) => ({
                  ...prev,
                  show: f === "all" ? undefined : f,
                }),
                replace: true,
              })
            }
            onOpenTeam={(n) =>
              void go({
                to: "/teams/$teamNumber",
                params: { teamNumber: String(n) },
              })
            }
            onPitScout={
              can(session, "scouting:create")
                ? (n) =>
                    void go({
                      to: "/scouting/pit/$teamNumber",
                      params: { teamNumber: String(n) },
                    })
                : undefined
            }
          />
          {state.stale ? (
            <StaleNote
              updatedAt={state.fetchedAt}
              offline={!online}
              now={now}
            />
          ) : null}
        </>
      )}
    </StackPage>
  )
}
