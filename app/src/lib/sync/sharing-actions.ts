// Sharing between teams (features/sharing.md): online only, never queued. The overview is read
// fresh each time the screen opens; the copies themselves arrive through the change feed.
import { decodeRecord } from "@/lib/api/adapters/entity-registry"
import type { DomainChange } from "@/lib/api/adapters/change-envelope-adapter"
import type { EntityName } from "@/lib/contracts/entities"
import { sharingResponse, wireShare } from "@/lib/contracts/sharing"
import type { Share, ShareKind, SharingOverview } from "@/lib/contracts/sharing"
import { applyChanges } from "./apply-envelope"
import type { LiveDeps, OnlineResult } from "./live-actions"
import { fail } from "./live-actions"

type Failed = Exclude<OnlineResult, { kind: "ok" }>

export interface SharingActions {
  overview: (
    eventKey: string
  ) => Promise<{ kind: "ok"; value: SharingOverview } | Failed>
  offer: (
    eventKey: string,
    toTeam: number,
    kinds: ReadonlyArray<ShareKind>
  ) => Promise<{ kind: "ok"; share: Share } | Failed>
  setKinds: (
    id: string,
    kinds: ReadonlyArray<ShareKind>
  ) => Promise<{ kind: "ok"; share: Share } | Failed>
  act: (
    id: string,
    action: "accept" | "decline" | "end"
  ) => Promise<{ kind: "ok"; share: Share } | Failed>
  hideTeam: (team: number, hidden: boolean) => Promise<OnlineResult>
  hideEntry: (
    entity: EntityName,
    id: string,
    hidden: boolean
  ) => Promise<OnlineResult>
}

async function apply(deps: LiveDeps, entity: EntityName, body: unknown) {
  const decoded = decodeRecord(entity, body)
  if (!decoded.ok) return
  const r = decoded.value as {
    id: string
    rev: number
    updatedAt: number
    eventKey?: string
  }
  await applyChanges(
    [
      {
        entity,
        op: "upsert",
        id: r.id,
        rev: r.rev,
        eventKey: r.eventKey ?? null,
        ts: r.updatedAt,
        record: decoded.value,
      } as DomainChange,
    ],
    deps
  )
}

export function sharingActions(deps: () => LiveDeps): SharingActions {
  const send = async (
    method: "POST" | "PATCH" | "PUT",
    path: string,
    body?: unknown
  ) =>
    deps().api.request({
      method,
      path,
      class: "write",
      idempotencyKey: deps().newId(),
      ...(body === undefined ? {} : { body }),
    })
  const share = async (
    p: ReturnType<typeof send>
  ): Promise<{ kind: "ok"; share: Share } | Failed> => {
    try {
      const parsed = wireShare.safeParse((await p).body)
      return parsed.success
        ? { kind: "ok", share: parsed.data }
        : { kind: "error", message: "Unexpected response" }
    } catch (error) {
      return fail(error) as Failed
    }
  }
  return {
    overview: async (eventKey) => {
      try {
        const res = await deps().api.request({
          method: "GET",
          path: `/sharing?eventKey=${encodeURIComponent(eventKey)}`,
          class: "delta",
        })
        const parsed = sharingResponse.safeParse(res.body)
        return parsed.success
          ? { kind: "ok", value: parsed.data }
          : { kind: "error", message: "Unexpected response" }
      } catch (error) {
        return fail(error) as Failed
      }
    },
    offer: (eventKey, toTeam, kinds) =>
      share(send("POST", "/sharing", { eventKey, toTeam, kinds })),
    setKinds: (id, kinds) =>
      share(send("PATCH", `/sharing/${encodeURIComponent(id)}`, { kinds })),
    act: (id, action) =>
      share(send("POST", `/sharing/${encodeURIComponent(id)}/${action}`)),
    hideTeam: async (team, hidden) => {
      try {
        const res = await send("PUT", "/sharing/hidden-teams", {
          team,
          hidden,
        })
        await apply(deps(), "teamSettings", res.body)
        return { kind: "ok" }
      } catch (error) {
        return fail(error)
      }
    },
    hideEntry: async (entity, id, hidden) => {
      try {
        const res = await send("PUT", "/sharing/hidden-entries", {
          entity,
          id,
          hidden,
        })
        await apply(deps(), entity, res.body)
        return { kind: "ok" }
      } catch (error) {
        return fail(error)
      }
    },
  }
}
