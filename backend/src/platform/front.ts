// Multi-team request routing (features/multi-team.md MT-6). One HTTP server; every request is
// handed to one team's Fastify app (or to the platform app for /platform/* and /teams). The team
// comes from, first match wins:
//   1. a /api/v1/t/<team>/ path prefix (media file URLs; stripped before routing)
//   2. the access token's `tid` (read here only to route; the team's app verifies the signature)
//   3. the X-VScout-Team header
//   4. the host: team<number>.<anything> (Host, or X-Forwarded-Host behind a trusted proxy)
//   5. DEFAULT_TEAM
// A token for one team with a header naming another answers 403 team_mismatch.
import type { IncomingMessage, ServerResponse } from "node:http"
import type { FastifyInstance } from "fastify"
import { API_PREFIX } from "../app.js"
import { HttpProblem, problem } from "../lib/problem.js"
import type { TeamRegistry } from "./registry.js"

export const TEAM_HEADER = "x-vscout-team"
const TEAM_PATH = /^\/api\/v1\/t\/(\d{1,5})(\/.*)?$/
const TEAM_HOST = /^team(\d{1,5})\./i

/** The `tid` of a JWT, without verifying it (routing only). */
export function peekTid(token: string): number | undefined {
  const part = token.split(".")[1]
  if (!part) return undefined
  try {
    const payload = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as { tid?: unknown }
    return typeof payload.tid === "number" && Number.isInteger(payload.tid) ? payload.tid : undefined
  } catch {
    return undefined
  }
}

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name]
  return Array.isArray(v) ? v[0] : v
}

export interface Resolved {
  team: number
  /** the URL to route, with any /t/<team> prefix removed */
  url: string
}

export function resolveTeam(req: IncomingMessage, defaultTeam: number, trustForwardedHost: boolean): Resolved {
  let url = req.url ?? "/"
  const [path, query] = [url.split("?")[0] ?? "", url.includes("?") ? url.slice(url.indexOf("?")) : ""]

  let fromPath: number | undefined
  const pm = TEAM_PATH.exec(path)
  if (pm) {
    fromPath = Number(pm[1])
    url = `${API_PREFIX}${pm[2] ?? "/"}${query}`
  }

  const bearer = /^Bearer\s+(.+)$/i.exec(header(req, "authorization") ?? "")?.[1]?.trim()
  const queryToken = new URLSearchParams(query.slice(1)).get("access_token") ?? undefined
  const token = bearer ?? queryToken
  const fromToken = token ? peekTid(token) : undefined

  const rawHeader = header(req, TEAM_HEADER)?.trim()
  let fromHeader: number | undefined
  if (rawHeader) {
    if (!/^\d{1,5}$/.test(rawHeader)) throw problem(400, "validation_failed", { errors: [{ path: "X-VScout-Team", code: "invalid" }] })
    fromHeader = Number(rawHeader)
  }

  const explicit = fromPath ?? fromHeader
  if (fromToken !== undefined && explicit !== undefined && fromToken !== explicit)
    throw problem(403, "team_mismatch", { detail: "This token belongs to another team" })

  const host = (trustForwardedHost ? header(req, "x-forwarded-host")?.split(",")[0]?.trim() : undefined) ?? header(req, "host") ?? ""
  const hm = TEAM_HOST.exec(host)
  const fromHost = hm ? Number(hm[1]) : undefined

  return { team: fromPath ?? fromToken ?? fromHeader ?? fromHost ?? defaultTeam, url }
}

function sendProblem(res: ServerResponse, e: HttpProblem) {
  if (res.headersSent) return
  res.statusCode = e.status
  res.setHeader("Content-Type", "application/problem+json")
  res.setHeader("Cache-Control", "no-store")
  for (const [k, v] of Object.entries(e.headers ?? {})) res.setHeader(k, v)
  res.end(JSON.stringify(e.body()))
}

/** Paths the platform app answers: the server admin's API and the public team list. */
function isPlatformPath(url: string): boolean {
  const path = url.split("?")[0] ?? ""
  return path === `${API_PREFIX}/teams` || path === `${API_PREFIX}/platform` || path.startsWith(`${API_PREFIX}/platform/`)
}

export function createFrontHandler(registry: TeamRegistry, platformApp: FastifyInstance, opts: { trustForwardedHost: boolean }) {
  return (req: IncomingMessage, res: ServerResponse) => {
    if (isPlatformPath(req.url ?? "")) {
      platformApp.routing(req, res)
      return
    }
    let resolved: Resolved
    try {
      resolved = resolveTeam(req, registry.defaultTeam, opts.trustForwardedHost)
      // CORS preflights carry no team or token; every team's app answers them identically
      if (req.method === "OPTIONS") resolved = { ...resolved, team: registry.defaultTeam }
      else registry.assertServable(resolved.team)
    } catch (e) {
      if (e instanceof HttpProblem) return sendProblem(res, e)
      throw e
    }
    req.url = resolved.url
    registry.open(resolved.team).then(
      (rt) => rt.app.routing(req, res),
      (e: unknown) => sendProblem(res, e instanceof HttpProblem ? e : problem(503, "team_unavailable"))
    )
  }
}
