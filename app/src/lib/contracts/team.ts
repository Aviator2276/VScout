// Multi-team servers (features/multi-team.md): the public team list and bulk accounts.
import { z } from "zod"
import { recordId, role } from "./primitives"

const number = z.number().int().min(0).max(99999)

/** GET /teams: active teams for the sign-in picker (absent when PUBLIC_TEAM_LIST is off) */
export const teamsResponse = z.looseObject({
  items: z.array(z.looseObject({ number, name: z.string() })),
  defaultTeam: number,
})
export type WireTeamsResponse = z.infer<typeof teamsResponse>

/** POST /admin/users/bulk */
export const bulkUsersRequest = z.object({
  role: role.exclude(["guest"]),
  password: z.string().min(8).max(200),
  /** tag names; the server creates missing ones (features/tags.md TG-7) */
  tags: z.array(z.string().trim().min(1).max(24)).max(10).optional(),
  accounts: z
    .array(
      z.object({
        username: z.string().min(2).max(40),
        displayName: z.string().max(60).optional(),
      })
    )
    .min(1)
    .max(200),
})
export type BulkUsersRequest = z.infer<typeof bulkUsersRequest>

export const bulkUsersResponse = z.looseObject({
  created: z.array(z.looseObject({ id: recordId, username: z.string() })),
  skipped: z.array(z.looseObject({ username: z.string(), code: z.string() })),
})
export type WireBulkUsersResponse = z.infer<typeof bulkUsersResponse>
