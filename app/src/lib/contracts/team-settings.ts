// teamSettings singleton (global, id 'team'): our team number, admin-set (R2-14, ADR-065).
import { z } from "zod"
import { TAG_PERMISSIONS } from "@/lib/tags/tags"
import type { TagPermission } from "@/lib/tags/tags"
import { teamNumber, wireServerMeta } from "./primitives"

/** A tag; unknown permissions from a newer server are dropped. */
export const wireTag = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  permissions: z
    .array(z.string())
    .catch([])
    .transform((ps) =>
      ps.filter((p): p is TagPermission =>
        (TAG_PERMISSIONS as ReadonlyArray<string>).includes(p)
      )
    ),
})

export const wireTeamSettings = z.looseObject({
  ...wireServerMeta,
  id: z.literal("team"),
  teamNumber: teamNumber.nullable().optional(),
  /** features/tags.md; absent on older servers */
  tags: z
    .array(z.lazy(() => wireTag))
    .optional()
    .catch(undefined),
  /** teams whose shared data is hidden here (features/sharing.md SH-7) */
  sharingHiddenTeams: z.array(teamNumber).optional().catch(undefined),
})
export type WireTeamSettings = z.infer<typeof wireTeamSettings>

export const putTeamSettingsRequest = z.object({
  baseRev: z.number().int().min(1),
  record: z.object({
    teamNumber: teamNumber.nullable(),
    tags: z.array(wireTag).optional(),
  }),
})
