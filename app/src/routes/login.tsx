import { createFileRoute, redirect, useRouter } from "@tanstack/react-router"
import { useEffect, useSyncExternalStore } from "react"
import { useGlossary } from "@/components/glossary/glossary-provider"
import { LoginScreen } from "@/features/auth/components/login-screen"
import { TeamPicker } from "@/features/auth/components/team-picker"
import { loginSearch } from "@/features/auth/types/login-search"
import { useOnline } from "@/hooks/use-online"
import { activeTeam, hostTeam, selectTeam, teamLabel } from "@/lib/team/team"
import { safeRedirect } from "@/utils/safe-redirect"

export const Route = createFileRoute("/login")({
  validateSearch: loginSearch,
  beforeLoad: async ({ context, search }) => {
    const session = await context.app().auth.ensureLoaded()
    if (session?.status === "active" && !search.reauth)
      throw redirect({ href: safeRedirect(search.redirect) })
  },
  loader: async ({ context }) => {
    // "Sign in again" keeps the same user: prefill their username
    const row = await context.app().db.session.get("current")
    return { username: row?.username ?? undefined }
  },
  component: LoginRoute,
})

function LoginRoute() {
  const { app } = Route.useRouteContext()
  const runtime = app()
  const glossary = useGlossary()
  const search = Route.useSearch()
  const { username } = Route.useLoaderData()
  const navigate = Route.useNavigate()
  const router = useRouter()
  const online = useOnline()
  const capabilities = useSyncExternalStore(
    runtime.capabilities.subscribe,
    runtime.capabilities.get,
    runtime.capabilities.get
  )

  const teamList = useSyncExternalStore(
    runtime.teams.subscribe,
    runtime.teams.getSnapshot,
    runtime.teams.getSnapshot
  )

  useEffect(() => {
    void runtime.loadMeta()
  }, [runtime, online])

  useEffect(() => {
    if (capabilities.multiTeam) void runtime.loadTeams()
  }, [runtime, online, capabilities.multiTeam])

  // the address fixes the team, or the server has one: no picker (features/multi-team.md MT-6)
  const fixed = hostTeam()
  const current = fixed ?? activeTeam() ?? teamList?.defaultTeam ?? null
  const currentTeam = teamList?.teams.find((t) => t.number === current)
  const showPicker =
    fixed === null && current !== null && (teamList?.teams.length ?? 0) > 1

  const done = async () => {
    void runtime.afterSignIn()
    await router.invalidate()
    await router.navigate({ href: safeRedirect(search.redirect) })
  }

  return (
    <LoginScreen
      online={online}
      guestLogin={capabilities.guestLogin}
      guestOpen={search.guest === true}
      onGuestOpenChange={(open) =>
        void navigate({
          search: (prev) => ({ ...prev, guest: open || undefined }),
          replace: !open,
        })
      }
      defaultUsername={search.reauth ? username : undefined}
      endedReason={search.reason}
      onSignIn={async (u, p) => {
        await runtime.auth.login(u, p)
        await done()
      }}
      onHelp={() => glossary?.open("guides")}
      teamName={
        currentTeam && !showPicker && teamList && teamList.teams.length > 1
          ? teamLabel(currentTeam)
          : undefined
      }
      teamPicker={
        showPicker && teamList ? (
          <TeamPicker
            teams={teamList.teams}
            value={current}
            onChange={(team) => {
              if (team === current) return
              // each team has its own database on this device: reopen the app for it
              selectTeam(team)
              location.reload()
            }}
          />
        ) : undefined
      }
      onJoinAsGuest={async (code) => {
        await runtime.auth.loginAsGuest(code)
        await done()
      }}
    />
  )
}
