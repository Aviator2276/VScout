// GET /teams → the sign-in picker's list (features/multi-team.md MT-6).
import { teamsResponse } from "@/lib/contracts/team"
import type { DecodeResult } from "./entity-registry"

export interface TeamOption {
  number: number
  name: string
}

export interface TeamList {
  teams: Array<TeamOption>
  defaultTeam: number
}

export function decodeTeams(raw: unknown): DecodeResult<TeamList> {
  const parsed = teamsResponse.safeParse(raw)
  if (!parsed.success) return { ok: false, error: parsed.error }
  return {
    ok: true,
    value: {
      teams: parsed.data.items.map((t) => ({ number: t.number, name: t.name })),
      defaultTeam: parsed.data.defaultTeam,
    },
  }
}
