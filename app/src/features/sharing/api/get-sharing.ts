// Sharing between teams (features/sharing.md): who may manage it, and the event's shares.
import { useCallback, useEffect, useState } from "react"
import type { SharingOverview } from "@/lib/contracts/sharing"
import {
  useDataRuntime,
  useSharingActions,
  useViewer,
} from "@/lib/db/react/data-runtime"
import type { DataState } from "@/lib/db/react/data-state"
import { useLiveOr } from "@/lib/db/react/data-state-hooks"
import { hasTagPermission } from "@/lib/tags/tags"

/** Admins and people with a Manage Sharing tag (SH-1). UX only: the server checks. */
export function useCanManageSharing(): boolean {
  const { db } = useDataRuntime()
  const viewer = useViewer()
  return useLiveOr(
    async () => {
      if (!viewer) return false
      if (viewer.role === "admin") return true
      const [me, team] = await Promise.all([
        db.users.get(viewer.userId),
        db.teamSettings.get("team"),
      ])
      return hasTagPermission(
        { role: viewer.role, tags: me?.tags ?? [] },
        team?.tags ?? [],
        "manageSharing"
      )
    },
    [viewer?.userId, viewer?.role],
    viewer?.role === "admin"
  )
}

/** The event's shares, read fresh from the server (online only). */
export function useSharingOverview(
  eventKey: string,
  enabled: boolean,
  online: boolean
): { state: DataState<SharingOverview>; reload: () => void } {
  const sharing = useSharingActions()
  const [state, setState] = useState<DataState<SharingOverview>>({
    status: "loading",
  })
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((t) => t + 1), [])
  useEffect(() => {
    if (!enabled || !online) return
    let live = true
    void sharing.overview(eventKey).then((r) => {
      if (!live) return
      setState(
        r.kind === "ok"
          ? { status: "success", data: r.value }
          : r.kind === "offline"
            ? { status: "missing", reason: "not-synced" }
            : {
                status: "error",
                error: {
                  code: "unknown",
                  message: "Couldn’t load sharing. Try again.",
                  cause: r.message,
                },
                retry: reload,
              }
      )
    })
    return () => {
      live = false
    }
  }, [sharing, eventKey, enabled, online, tick, reload])
  return {
    state: online ? state : { status: "missing", reason: "not-synced" },
    reload,
  }
}
