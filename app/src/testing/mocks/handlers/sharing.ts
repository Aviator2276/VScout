// Sharing between teams (features/sharing.md, http-api-contract "Sharing"). The mock is the first
// team in mockBackend.teams; copies aren't made, only the shares themselves.
import { http, HttpResponse } from "msw"
import { mockBackend } from "../mock-backend"
import { problemResponse } from "./problem"

const self = () => mockBackend.teams[0]?.number ?? 0
const team = (n: number) => ({
  number: n,
  name: mockBackend.teams.find((t) => t.number === n)?.name ?? "",
})

function hiddenTeams(): number[] {
  const v = mockBackend.records.get("teamSettings:team")?.sharingHiddenTeams
  return Array.isArray(v) ? (v as number[]) : []
}

function view(s: Record<string, unknown>) {
  return {
    ...s,
    fromTeam: team(s.fromTeam as number),
    toTeam: team(s.toTeam as number),
  }
}

export const sharingHandlers = [
  http.get("*/api/v1/sharing", ({ request }) => {
    if (mockBackend.teams.length < 2) return problemResponse(404, "not_found")
    const ek = new URL(request.url).searchParams.get("eventKey") ?? ""
    return HttpResponse.json({
      team: self(),
      teams: mockBackend.teams
        .filter((t) => t.number !== self())
        .map((t) => team(t.number)),
      shares: mockBackend.shares
        .filter(
          (s) =>
            s.eventKey === ek &&
            (s.status === "offered" || s.status === "active")
        )
        .map(view),
      hiddenTeams: hiddenTeams(),
    })
  }),
  http.post("*/api/v1/sharing", async ({ request }) => {
    const b = (await request.json()) as {
      eventKey: string
      toTeam: number
      kinds: string[]
    }
    const s = {
      id: crypto.randomUUID(),
      eventKey: b.eventKey,
      fromTeam: self(),
      toTeam: b.toTeam,
      kinds: b.kinds,
      status: "offered",
    }
    mockBackend.shares.push(s)
    return HttpResponse.json(view(s), { status: 201 })
  }),
  http.patch("*/api/v1/sharing/:id", async ({ params, request }) => {
    const s = mockBackend.shares.find((x) => x.id === params.id)
    if (!s) return problemResponse(404, "not_found")
    s.kinds = ((await request.json()) as { kinds: string[] }).kinds
    return HttpResponse.json(view(s))
  }),
  http.post("*/api/v1/sharing/:id/:action", ({ params }) => {
    const s = mockBackend.shares.find((x) => x.id === params.id)
    if (!s) return problemResponse(404, "not_found")
    s.status =
      params.action === "accept"
        ? "active"
        : params.action === "decline"
          ? "declined"
          : "ended"
    return HttpResponse.json(view(s))
  }),
  http.put("*/api/v1/sharing/hidden-teams", async ({ request }) => {
    const b = (await request.json()) as { team: number; hidden: boolean }
    const current = mockBackend.records.get("teamSettings:team") ?? {
      id: "team",
      rev: 0,
      teamNumber: null,
    }
    const next = new Set(hiddenTeams())
    if (b.hidden) next.add(b.team)
    else next.delete(b.team)
    const rec = {
      ...current,
      sharingHiddenTeams: [...next],
      rev: Number(current.rev) + 1,
      updatedAt: new Date(mockBackend.now()).toISOString(),
    }
    mockBackend.records.set("teamSettings:team", rec)
    return HttpResponse.json(rec)
  }),
]
