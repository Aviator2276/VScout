// GET /match-timing (push-contract `match`): the team's average match-timing correction, from the
// people who changed theirs from the default.
import { z } from "zod"

export const matchTimingResponse = z.object({
  averageOffsetMinutes: z.number().nullable(),
  users: z.number().int().nonnegative(),
})
export type MatchTimingResponse = z.infer<typeof matchTimingResponse>
