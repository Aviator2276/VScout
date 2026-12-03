// Server admin requests (lib/contracts/platform.ts). HTTP only (class "auth"): the platform API
// isn't reachable over a team's MQTT RPC. The token is passed per call and kept in memory by the
// screen; nothing here touches the team database.
import { z } from "zod"
import type { ApiClient } from "@/lib/api/api-client"
import { isoToMs } from "@/lib/api/adapters/time"
import {
  platformLoginResponse,
  platformMe,
  platformTeamList,
  platformTeamResponse,
} from "@/lib/contracts/platform"
import { bulkUsersResponse } from "@/lib/contracts/team"
import type { BulkUsersRequest } from "@/lib/contracts/team"
import type { BulkUsersResult } from "@/lib/sync/admin-actions"
import type {
  CreateTeamRequest,
  WirePlatformTeam,
} from "@/lib/contracts/platform"

export interface PlatformTeam {
  number: number
  name: string
  status: "active" | "suspended" | "deleting"
  isDefault: boolean
  accounts: number | null
  createdAt: number
  deleteAfter: number | null
}

export interface PlatformSession {
  token: string
  expiresAt: number
  username: string
}

function toTeam(t: WirePlatformTeam): PlatformTeam {
  return {
    number: t.number,
    name: t.name,
    status: t.status,
    isDefault: t.isDefault,
    accounts: t.accounts,
    createdAt: isoToMs(t.createdAt),
    deleteAfter: t.deleteAfter ? isoToMs(t.deleteAfter) : null,
  }
}

class UnexpectedResponse extends Error {
  constructor() {
    super("unexpected_response")
  }
}

function call(
  api: ApiClient,
  token: string | null,
  opts: {
    method: "GET" | "POST" | "PATCH" | "DELETE"
    path: string
    body?: unknown
  }
) {
  return api.request({
    ...opts,
    class: "auth",
    anonymous: true,
    ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
  })
}

export async function platformLogin(
  api: ApiClient,
  username: string,
  password: string
): Promise<PlatformSession> {
  const res = await call(api, null, {
    method: "POST",
    path: "/platform/auth/login",
    body: { username, password },
  })
  const p = platformLoginResponse.safeParse(res.body)
  if (!p.success) throw new UnexpectedResponse()
  return {
    token: p.data.accessToken,
    expiresAt: isoToMs(p.data.accessExpiresAt),
    username: p.data.admin.username,
  }
}

export async function listTeams(
  api: ApiClient,
  token: string
): Promise<Array<PlatformTeam>> {
  const res = await call(api, token, { method: "GET", path: "/platform/teams" })
  const p = platformTeamList.safeParse(res.body)
  if (!p.success) throw new UnexpectedResponse()
  return p.data.items.map(toTeam)
}

async function teamCall(
  api: ApiClient,
  token: string,
  opts: Parameters<typeof call>[2]
) {
  const res = await call(api, token, opts)
  const p = platformTeamResponse.safeParse(res.body)
  if (!p.success) throw new UnexpectedResponse()
  return {
    team: toTeam(p.data.team),
    admin: p.data.admin
      ? {
          username: p.data.admin.user.username,
          passphrase: p.data.admin.passphrase,
        }
      : null,
  }
}

export const createTeam = (
  api: ApiClient,
  token: string,
  body: CreateTeamRequest
) => teamCall(api, token, { method: "POST", path: "/platform/teams", body })

export const updateTeam = (
  api: ApiClient,
  token: string,
  team: number,
  patch: { name?: string; status?: "active" | "suspended" }
) =>
  teamCall(api, token, {
    method: "PATCH",
    path: `/platform/teams/${team}`,
    body: patch,
  })

export const deleteTeam = (api: ApiClient, token: string, team: number) =>
  teamCall(api, token, { method: "DELETE", path: `/platform/teams/${team}` })

export async function platformInfo(
  api: ApiClient,
  token: string
): Promise<{ defaultTeam: number; deleteGraceDays: number }> {
  const res = await call(api, token, { method: "GET", path: "/platform/me" })
  const p = platformMe.safeParse(res.body)
  if (!p.success) throw new UnexpectedResponse()
  return {
    defaultTeam: p.data.defaultTeam,
    deleteGraceDays: p.data.deleteGraceDays,
  }
}

/** POST /platform/teams/:n/accounts: many accounts with one common password (MT-12) */
export async function createAccounts(
  api: ApiClient,
  token: string,
  team: number,
  body: BulkUsersRequest
): Promise<BulkUsersResult> {
  const res = await call(api, token, {
    method: "POST",
    path: `/platform/teams/${team}/accounts`,
    body,
  })
  const p = bulkUsersResponse.safeParse(res.body)
  if (!p.success) throw new UnexpectedResponse()
  return {
    created: p.data.created.map((u) => ({ id: u.id, username: u.username })),
    skipped: p.data.skipped.map((s) => ({
      username: s.username,
      code: s.code,
    })),
  }
}

const teamTags = z.looseObject({
  items: z.array(z.looseObject({ id: z.string(), name: z.string().min(1) })),
})

/** A team's tag names, for the bulk accounts sheet (features/tags.md). Older servers: none. */
export async function teamTagNames(
  api: ApiClient,
  token: string,
  team: number
): Promise<string[]> {
  try {
    const res = await call(api, token, {
      method: "GET",
      path: `/platform/teams/${team}/tags`,
    })
    const p = teamTags.safeParse(res.body)
    return p.success ? p.data.items.map((t) => t.name) : []
  } catch {
    return []
  }
}
