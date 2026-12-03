import { createFileRoute } from "@tanstack/react-router"
import { useCallback, useEffect, useState } from "react"
import { Plus, UsersRound } from "@/components/icons/icon"
import { DataView } from "@/components/data-view/data-view"
import { StackPage } from "@/components/layout/stack-page"
import { List } from "@/components/list/list"
import { Button } from "@/components/controls/button"
import { BulkAccountsSheet } from "@/features/admin/components/bulk-accounts-sheet"
import { exportTeam } from "@/features/server-admin/api/export-team"
import {
  createAccounts,
  createTeam,
  deleteTeam,
  listTeams,
  platformInfo,
  platformLogin,
  teamTagNames,
  updateTeam,
} from "@/features/server-admin/api/platform-api"
import type {
  PlatformSession,
  PlatformTeam,
} from "@/features/server-admin/api/platform-api"
import { NewTeamSheet } from "@/features/server-admin/components/new-team-sheet"
import { ServerAdminSignIn } from "@/features/server-admin/components/server-admin-sign-in"
import { TeamSheet } from "@/features/server-admin/components/team-sheet"
import {
  isSessionEnded,
  platformMessage,
  statusText,
} from "@/features/server-admin/utils/messages"
import { useOnline } from "@/hooks/use-online"
import type { DataState } from "@/lib/db/react/data-state"
import { toAppError } from "@/lib/errors"
import { teamLabel } from "@/lib/team/team"

export const Route = createFileRoute("/server-admin")({
  component: ServerAdmin,
})

// The server admin's screen (features/multi-team.md MT-4, MT-7, MT-14). Outside the team area: it
// has its own 1-hour token, kept in memory only (closing the page signs out), and it never reads or
// writes the team database. Online only, like every admin action.
function ServerAdmin() {
  const { app } = Route.useRouteContext()
  const api = app().api
  const online = useOnline()
  const [session, setSession] = useState<PlatformSession | null>(null)
  const [graceDays, setGraceDays] = useState(30)
  const [state, setState] = useState<DataState<Array<PlatformTeam>>>({
    status: "idle",
  })
  const [selected, setSelected] = useState<number | null>(null)
  const [adding, setAdding] = useState(false)
  const [addingAccounts, setAddingAccounts] = useState<PlatformTeam | null>(
    null
  )
  const [accountTags, setAccountTags] = useState<ReadonlyArray<string>>([])
  const [ended, setEnded] = useState(false)
  const [attempt, setAttempt] = useState(0)

  const fail = useCallback((error: unknown): never => {
    if (isSessionEnded(error)) {
      setSession(null)
      setEnded(true)
    }
    throw new Error(platformMessage(error))
  }, [])

  useEffect(() => {
    if (!session) return
    listTeams(api, session.token).then(
      (teams) => setState({ status: "success", data: teams }),
      (error: unknown) => {
        if (isSessionEnded(error)) {
          setSession(null)
          setEnded(true)
          return
        }
        setState({
          status: "error",
          error: toAppError(error),
          retry: () => {
            setState({ status: "loading" })
            setAttempt((n) => n + 1)
          },
        })
      }
    )
    void platformInfo(api, session.token).then(
      (i) => setGraceDays(i.deleteGraceDays),
      () => undefined
    )
    // the token lasts an hour: sign out when it ends rather than fail on the next tap
    const t = setTimeout(
      () => {
        setSession(null)
        setEnded(true)
      },
      Math.max(0, session.expiresAt - Date.now())
    )
    return () => clearTimeout(t)
  }, [api, session, attempt])

  const replace = (team: PlatformTeam) =>
    setState((s) =>
      s.status === "success"
        ? {
            status: "success",
            data: s.data.some((t) => t.number === team.number)
              ? s.data.map((t) => (t.number === team.number ? team : t))
              : [...s.data, team].sort((a, b) => a.number - b.number),
          }
        : s
    )

  const team =
    state.status === "success"
      ? (state.data.find((t) => t.number === selected) ?? null)
      : null

  if (!session)
    return (
      <StackPage title="Server Admin">
        <div className="px-4">
          {ended ? (
            <p
              role="status"
              className="mb-4 rounded-xl bg-muted px-3 py-2 text-center text-footnote"
            >
              Your server admin session ended. Sign in again.
            </p>
          ) : null}
          <ServerAdminSignIn
            online={online}
            onSignIn={async (u, p) => {
              try {
                const next = await platformLogin(api, u, p)
                setState({ status: "loading" })
                setSession(next)
                setEnded(false)
              } catch (error) {
                throw new Error(platformMessage(error))
              }
            }}
          />
        </div>
      </StackPage>
    )

  const token = session.token
  return (
    <StackPage
      title="Teams"
      trailing={
        <button
          type="button"
          aria-label="Add Team"
          disabled={!online}
          onClick={() => setAdding(true)}
          className="inline-flex size-11 items-center justify-center rounded-full text-primary disabled:opacity-40"
        >
          <Plus aria-hidden size={24} />
        </button>
      }
    >
      <DataView state={state} size="page">
        <DataView.Empty
          icon={UsersRound}
          title="No teams yet. Add the first one."
        />
        <DataView.Error title="Couldn’t load the teams." />
        <DataView.Success>
          {(teams: ReadonlyArray<PlatformTeam>) => (
            <List.Section
              footer={`Signed in as ${session.username}. Closing this page signs you out.`}
            >
              {teams.map((t) => (
                <List.Row
                  key={t.number}
                  title={teamLabel(t)}
                  subtitle={statusText(t, Date.now())}
                  onSelect={() => setSelected(t.number)}
                />
              ))}
            </List.Section>
          )}
        </DataView.Success>
      </DataView>
      <div className="px-4 pt-2">
        <Button variant="plain" onClick={() => setSession(null)}>
          Sign Out
        </Button>
      </div>

      <TeamSheet
        team={team}
        graceDays={graceDays}
        onClose={() => setSelected(null)}
        actions={{
          rename: async (name) => {
            if (!team) return
            replace(
              (await updateTeam(api, token, team.number, { name }).catch(fail))
                .team
            )
          },
          setStatus: async (status) => {
            if (!team) return
            replace(
              (
                await updateTeam(api, token, team.number, { status }).catch(
                  fail
                )
              ).team
            )
          },
          addAccounts: () => {
            if (!team) return
            setAddingAccounts(team)
            setAccountTags([])
            void teamTagNames(api, token, team.number).then(setAccountTags)
            setSelected(null)
          },
          exportData: async () => {
            if (!team) return
            await exportTeam(token, team.number).catch(() => {
              throw new Error("Couldn’t export the data. Try again.")
            })
          },
          remove: async () => {
            if (!team) return
            replace(
              (await deleteTeam(api, token, team.number).catch(fail)).team
            )
          },
        }}
      />
      <BulkAccountsSheet
        open={addingAccounts !== null}
        online={online}
        {...(addingAccounts ? { teamName: teamLabel(addingAccounts) } : {})}
        tagOptions={accountTags}
        onClose={() => setAddingAccounts(null)}
        onCreate={async (input) => {
          if (!addingAccounts) return { kind: "error" }
          try {
            const r = await createAccounts(
              api,
              token,
              addingAccounts.number,
              input
            )
            // refresh the account count
            setAttempt((n) => n + 1)
            return { kind: "ok", ...r }
          } catch (error) {
            if (isSessionEnded(error)) {
              setSession(null)
              setEnded(true)
            }
            return { kind: "error", message: platformMessage(error) }
          }
        }}
      />
      <NewTeamSheet
        open={adding}
        onClose={() => setAdding(false)}
        onCreate={async (body) => {
          const r = await createTeam(api, token, body).catch(fail)
          replace(r.team)
          return { label: teamLabel(r.team), admin: r.admin }
        }}
      />
    </StackPage>
  )
}
