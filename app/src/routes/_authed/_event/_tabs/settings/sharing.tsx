import { createFileRoute } from "@tanstack/react-router"
import { useSyncExternalStore } from "react"
import { z } from "zod"
import { DataView } from "@/components/data-view/data-view"
import { Plus, Share2 } from "@/components/icons/icon"
import { NavBackButton } from "@/components/layout/nav-back-button"
import { StackPage } from "@/components/layout/stack-page"
import { List } from "@/components/list/list"
import { useToast } from "@/components/overlays/toaster"
import {
  useCanManageSharing,
  useSharingOverview,
} from "@/features/sharing/api/get-sharing"
import { ShareSheet } from "@/features/sharing/components/share-sheet"
import { SharingSections } from "@/features/sharing/components/sharing-sections"
import { useOnline } from "@/hooks/use-online"
import { usePrefs, useSetPrefs } from "@/hooks/use-prefs"
import { requirePermission } from "@/lib/authorization"
import type { SharingOverview } from "@/lib/contracts/sharing"
import { useSharingActions } from "@/lib/db/react/data-runtime"

export const Route = createFileRoute("/_authed/_event/_tabs/settings/sharing")({
  beforeLoad: ({ context }) => {
    // guests never see shared data (SH-10)
    requirePermission(context.session, "scouting:create")
  },
  validateSearch: z.object({
    /** "new", or a share id */
    share: z.string().max(64).optional().catch(undefined),
  }),
  component: Sharing,
})

// features/sharing.md: everyone turns shared data on for themselves; people who manage sharing
// also offer, accept and stop shares for the event.
function Sharing() {
  const { app, event } = Route.useRouteContext()
  const runtime = app()
  const caps = useSyncExternalStore(
    runtime.capabilities.subscribe,
    runtime.capabilities.get,
    runtime.capabilities.get
  )
  const prefs = usePrefs()
  const setPrefs = useSetPrefs()
  const manage = useCanManageSharing() && caps.sharing === true
  const online = useOnline()
  const { state, reload } = useSharingOverview(event.key, manage, online)
  const actions = useSharingActions()
  const toast = useToast()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const openSheet = (share: string | undefined) =>
    void navigate({ search: { share }, replace: share === undefined })
  const overview = state.status === "success" ? state.data : null
  const editing =
    overview && search.share && search.share !== "new"
      ? (overview.shares.find((s) => s.id === search.share) ?? null)
      : null
  const done = (
    p: Promise<{ kind: string }>,
    title: string | null,
    close = true
  ) =>
    void p.then((r) => {
      if (r.kind === "ok") {
        if (close) openSheet(undefined)
        if (title) toast.show({ title })
        reload()
      } else toast.show({ title: "Couldn’t save. Try again." })
    })
  return (
    <StackPage
      title="Sharing"
      leading={<NavBackButton parentHref="/settings" label="Settings" />}
      trailing={
        manage ? (
          <button
            type="button"
            aria-label="Share Data"
            disabled={!online || !overview}
            onClick={() => openSheet("new")}
            className="inline-flex size-11 items-center justify-center rounded-full text-primary disabled:opacity-40"
          >
            <Plus aria-hidden size={24} />
          </button>
        ) : undefined
      }
    >
      <List.Section footer="Shared entries are marked with their team.">
        <List.Toggle
          title="Show Data From Other Teams"
          checked={prefs.showSharedData}
          onCheckedChange={(showSharedData) =>
            void setPrefs({ showSharedData })
          }
        />
      </List.Section>
      {manage ? (
        <DataView state={state} size="page">
          <DataView.Missing
            not-synced={{
              icon: Share2,
              title: "You’re Offline",
              description: "Connect to manage sharing.",
            }}
          />
          <DataView.Error title="Couldn’t load sharing." />
          <DataView.Success>
            {(o: SharingOverview) => (
              <SharingSections
                overview={o}
                online={online}
                onAnswer={(s, accept) =>
                  done(
                    actions.act(s.id, accept ? "accept" : "decline"),
                    accept ? `Sharing with Team ${s.fromTeam.number}` : null,
                    false
                  )
                }
                onOpen={(s) => openSheet(s.id)}
                onShowTeam={(team, show) =>
                  done(actions.hideTeam(team, !show), null, false)
                }
              />
            )}
          </DataView.Success>
        </DataView>
      ) : null}
      {manage && overview ? (
        <ShareSheet
          open={search.share === "new" || editing !== null}
          teams={overview.teams.filter(
            (t) =>
              !overview.shares.some(
                (s) =>
                  s.fromTeam.number === overview.team &&
                  s.toTeam.number === t.number
              )
          )}
          editing={
            editing
              ? { team: editing.toTeam.number, kinds: editing.kinds }
              : null
          }
          onClose={() => openSheet(undefined)}
          onShare={(team, kinds) =>
            editing
              ? done(actions.setKinds(editing.id, kinds), "Saved")
              : done(
                  actions.offer(event.key, team, kinds),
                  `Sent to Team ${team}`
                )
          }
          onStop={() =>
            editing &&
            done(
              actions.act(editing.id, "end"),
              `Stopped sharing with Team ${editing.toTeam.number}`
            )
          }
        />
      ) : null}
    </StackPage>
  )
}
