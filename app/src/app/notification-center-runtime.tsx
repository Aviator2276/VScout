// Wires the notification center into the app (features/notifications-center.md N3): the settings
// it shows (this device's push state + the synced switches), where tapping goes, and what an
// action does. Mounted by SessionRuntime, so every signed-in page has the bell's sheet.
import { useRouter } from "@tanstack/react-router"
import { useEffect, useState } from "react"
import type { ReactNode } from "react"
import { useToast } from "@/components/overlays/toaster"
import { NotificationCenter } from "@/features/notifications/components/notification-center"
import { NotificationSettings } from "@/features/notifications/components/notification-settings"
import type { TeamTiming } from "@/features/notifications/components/notification-settings"
import { useOnline } from "@/hooks/use-online"
import { matchTimingResponse } from "@/lib/contracts/match-timing"
import { usePrefs, useSetPrefs } from "@/hooks/use-prefs"
import { useSession } from "@/hooks/use-session"
import type { AppRuntime } from "./runtime"
import { useAppUpdate } from "./update-runtime"
import { usePushState } from "./use-push-state"

/** The notification switches, used by the sheet's settings view and /settings/notifications. */
export function NotificationSettingsPanel({ app }: { app: AppRuntime }) {
  const state = usePushState(app)
  const prefs = usePrefs()
  const setPrefs = useSetPrefs()
  const toast = useToast()
  const session = useSession(app.auth)
  const guest = session?.role === "guest"
  const teamTiming = useTeamTiming(
    app,
    !guest,
    prefs.notifications.matchOffsetMinutes
  )
  return (
    <NotificationSettings
      teamTiming={teamTiming}
      state={state}
      prefs={prefs.notifications}
      guest={guest}
      onEnable={() => void app.push.enable()}
      onDisable={() => void app.push.disable()}
      onTest={() =>
        void app.push
          .test()
          .then(() =>
            toast.show({
              title: "Test sent. It should arrive in a few seconds.",
            })
          )
          .catch(() =>
            toast.show({
              title: "Couldn’t send a test. Check your connection.",
            })
          )
      }
      onChange={(patch) =>
        void setPrefs({ notifications: { ...prefs.notifications, ...patch } })
      }
    />
  )
}

/**
 * The team's average match-timing correction (GET /match-timing), online only. Re-read when my own
 * offset changes, since it's part of the average. null = unknown (offline, older server).
 */
function useTeamTiming(
  app: AppRuntime,
  enabled: boolean,
  myOffset: number
): TeamTiming | null {
  const online = useOnline()
  const [timing, setTiming] = useState<TeamTiming | null>(null)
  useEffect(() => {
    const admin = app.dataRuntime.admin
    if (!enabled || !online || !admin) return
    let live = true
    // a plain signed-in GET: fetchOptional sits with the admin actions but isn't admin-only
    const t = setTimeout(() => {
      void admin
        .fetchOptional("/match-timing", matchTimingResponse)
        .then((r) => {
          if (live) setTiming(r.kind === "ok" ? r.value : null)
        })
    }, 600) // after the settings write has reached the server
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [app, enabled, online, myOffset])
  return timing
}

export function NotificationCenterRuntime({
  app,
  children,
}: {
  app: AppRuntime
  children: ReactNode
}) {
  const router = useRouter()
  const update = useAppUpdate()
  return (
    <NotificationCenter
      settings={<NotificationSettingsPanel app={app} />}
      onNavigate={(href) => void router.navigate({ href })}
      // "update" is the only action so far (NotificationRow["action"])
      onAction={() => update.apply()}
    >
      {children}
    </NotificationCenter>
  )
}
