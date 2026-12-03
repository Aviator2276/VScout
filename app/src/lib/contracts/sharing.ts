// Sharing between teams at an event (features/sharing.md, http-api-contract "Sharing").
import { z } from "zod"
import { eventKey, teamNumber } from "./primitives"

export const SHARE_KINDS = [
  "scoutEntry",
  "pitScouting",
  "postScouting",
  "comment",
] as const
export type ShareKind = (typeof SHARE_KINDS)[number]

const shareTeam = z.object({
  number: teamNumber,
  name: z.string().max(120).catch(""),
})
export type ShareTeam = z.infer<typeof shareTeam>

export const wireShare = z.object({
  id: z.string().min(1).max(64),
  eventKey,
  fromTeam: shareTeam,
  toTeam: shareTeam,
  // unknown kinds from a newer server are dropped
  kinds: z
    .array(z.string())
    .transform((ks) =>
      ks.filter((k): k is ShareKind =>
        (SHARE_KINDS as ReadonlyArray<string>).includes(k)
      )
    ),
  status: z.enum(["offered", "active", "declined", "ended"]),
})
export type Share = z.infer<typeof wireShare>

export const sharingResponse = z.object({
  /** this team */
  team: teamNumber,
  teams: z.array(shareTeam),
  shares: z.array(wireShare),
  hiddenTeams: z.array(teamNumber).catch([]),
})
export type SharingOverview = z.infer<typeof sharingResponse>
