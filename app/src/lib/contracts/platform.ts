// The server admin's API (backend/REQUIREMENTS.md §17.6, features/multi-team.md MT-4, MT-7, MT-14).
// It has its own token and never reaches a team's data.
import { z } from "zod"
import { isoDateTime } from "./primitives"

const teamNumber = z.number().int().min(0).max(99999)

export const platformLoginResponse = z.looseObject({
  accessToken: z.string().min(1),
  accessExpiresAt: isoDateTime,
  admin: z.looseObject({ id: z.string(), username: z.string() }),
})

export const platformTeam = z.looseObject({
  number: teamNumber,
  name: z.string(),
  status: z.enum(["active", "suspended", "deleting"]).catch("suspended"),
  isDefault: z.boolean().default(false),
  accounts: z.number().int().nullable().catch(null),
  createdAt: isoDateTime,
  deleteAfter: isoDateTime.optional(),
})
export type WirePlatformTeam = z.infer<typeof platformTeam>

export const platformTeamList = z.looseObject({ items: z.array(platformTeam) })
export const platformTeamResponse = z.looseObject({
  team: platformTeam,
  admin: z
    .looseObject({
      user: z.looseObject({ username: z.string() }),
      passphrase: z.string().nullable(),
    })
    .optional(),
})

export const createTeamRequest = z.object({
  number: teamNumber,
  name: z.string().trim().max(80),
  admin: z
    .object({
      username: z.string().min(2).max(40),
      displayName: z.string().max(60).optional(),
      password: z.string().min(8).max(200).optional(),
    })
    .optional(),
})
export type CreateTeamRequest = z.infer<typeof createTeamRequest>

export const platformMe = z.looseObject({
  admin: z.looseObject({ username: z.string() }),
  defaultTeam: teamNumber,
  deleteGraceDays: z.number().int().min(0).catch(30).default(30),
})
