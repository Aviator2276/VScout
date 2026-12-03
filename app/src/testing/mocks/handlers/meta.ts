import { http, HttpResponse } from "msw"
import { wireMeta } from "../../factories/wire"
import { mockBackend } from "../mock-backend"
import { problemResponse } from "./problem"

export const metaHandlers = [
  // the server clock: the client derives its clock skew from it (dev: real time)
  http.get("*/api/v1/meta", () =>
    HttpResponse.json(
      wireMeta({
        serverTime: mockBackend.at(),
        capabilities: {
          mqttRpc: true,
          restore: true,
          guestLogin: true,
          reactions: true,
          // the dev server streams changes over SSE (dev-stack/mock-api/serve.mjs)
          ...(mockBackend.perDeviceSessions
            ? { changeStream: true, demoSeed: true }
            : {}),
          ...(mockBackend.teams.length > 0 ? { multiTeam: true } : {}),
          ...(mockBackend.teams.length > 1 ? { sharing: true } : {}),
        },
      })
    )
  ),

  // the sign-in team picker (features/multi-team.md MT-6); the mock keeps one data set for all
  http.get("*/api/v1/teams", () =>
    mockBackend.teams.length === 0
      ? problemResponse(404, "not_found")
      : HttpResponse.json({
          items: mockBackend.teams,
          defaultTeam: mockBackend.teams[0]?.number ?? 0,
        })
  ),
]
