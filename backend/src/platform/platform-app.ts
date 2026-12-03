// The server admin's API and the public team list (features/multi-team.md MT-4, MT-7, MT-14).
// The server admin manages teams; it never reads a team's scouting data (team endpoints refuse
// its token, see Guard).
//
//   GET    /teams                              public: active teams for the sign-in picker
//   POST   /platform/auth/login                { username, password } → access token (1 h)
//   GET    /platform/me
//   GET    /platform/teams                     every team with status and account count
//   POST   /platform/teams                     { number, name, admin?: { username, displayName?, password? } }
//   PATCH  /platform/teams/:n                  { name?, status?: "active" | "suspended" }
//   DELETE /platform/teams/:n                  mark for deletion (export window, then purge)
//   POST   /platform/teams/:n/accounts         bulk accounts with one common password
//   GET    /platform/teams/:n/export           the team's database (SQLite file)
import { randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import Fastify from "fastify"
import type { FastifyInstance, FastifyRequest } from "fastify"
import cors from "@fastify/cors"
import { z } from "zod"
import { corsOrigins } from "../config.js"
import { TokenService } from "../auth/tokens.js"
import { iso } from "../lib/clock.js"
import { burnPasswordCheck, hashPassword, verifyPassword } from "../lib/passwords.js"
import { HttpProblem, problem, zodErrors } from "../lib/problem.js"
import { RateLimiter } from "../lib/rate-limit.js"
import { bulkTagNames, bulkUsersBody } from "../routes/admin.js"
import type { TeamRegistry, TeamRow } from "./registry.js"

interface AdminRow {
  id: string
  username: string
  password_hash: string
  tokens_valid_after: number
  created_at: number
}

const PLATFORM_TOKEN_TTL_SEC = 3600

function parse<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const r = schema.safeParse(body ?? {})
  if (!r.success) throw problem(422, "validation_failed", { errors: zodErrors(r.error.issues) })
  return r.data
}

/** Creates or updates the server admin named in the environment (MT-4). */
export async function ensurePlatformAdmin(registry: TeamRegistry, username?: string, password?: string) {
  if (!username || !password) return
  const db = registry.db
  const existing = db.get<AdminRow>("SELECT * FROM platform_admins WHERE username = ?", username)
  if (!existing) {
    db.run(
      "INSERT INTO platform_admins (id, username, password_hash, tokens_valid_after, created_at) VALUES (?, ?, ?, 0, ?)",
      randomUUID(),
      username,
      await hashPassword(password),
      registry.clock.now()
    )
  } else if (!(await verifyPassword(password, existing.password_hash))) {
    // the environment is the source of truth: a changed password replaces the old one and ends its tokens
    db.run("UPDATE platform_admins SET password_hash = ?, tokens_valid_after = ? WHERE id = ?", await hashPassword(password), registry.clock.now(), existing.id)
  }
}

export async function buildPlatformApp(registry: TeamRegistry): Promise<FastifyInstance> {
  const config = registry.config
  const clock = registry.clock
  const db = registry.db
  const tokens = new TokenService(db, clock, PLATFORM_TOKEN_TTL_SEC, config.JWT_PRIVATE_KEY)
  const limiter = new RateLimiter(clock, 10, 10 * 60_000)

  const app = Fastify({
    logger: false,
    trustProxy:
      typeof config.TRUST_PROXY === "number"
        ? ((hops: number) => (_addr: string, i: number) => i < hops)(config.TRUST_PROXY)
        : config.TRUST_PROXY,
    bodyLimit: 1024 * 1024,
  })
  await app.register(cors, {
    origin: corsOrigins(config.PWA_ORIGIN),
    credentials: true,
    allowedHeaders: ["Authorization", "Content-Type", "X-Client-Version", "X-VScout-Team", "Idempotency-Key"],
    // Content-Disposition: the export's file name
    exposedHeaders: ["Retry-After", "Date", "Content-Disposition"],
    methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    maxAge: 600,
  })
  app.addHook("onSend", async (_req, reply, payload) => {
    reply.header("X-Content-Type-Options", "nosniff")
    reply.header("X-Frame-Options", "DENY")
    if (!reply.hasHeader("Cache-Control")) reply.header("Cache-Control", "no-store")
    return payload
  })
  app.setErrorHandler((err, _req, reply) => {
    const p =
      err instanceof HttpProblem
        ? err
        : (err as { statusCode?: number }).statusCode && ((err as { statusCode: number }).statusCode < 500)
          ? problem((err as { statusCode: number }).statusCode, "validation_failed", { detail: (err as Error).message })
          : problem(500, "internal_error")
    for (const [k, v] of Object.entries(p.headers)) reply.header(k, v)
    void reply.status(p.status).type("application/problem+json").send(p.body())
  })
  app.setNotFoundHandler((_req, reply) => {
    void reply.status(404).type("application/problem+json").send(problem(404, "not_found").body())
  })

  const admin = async (req: FastifyRequest): Promise<AdminRow> => {
    const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")
    if (!m) throw problem(401, "token_invalid", { detail: "Bearer token required" })
    const c = await tokens.verify((m[1] as string).trim())
    if (c.role !== "platform") throw problem(403, "role_required", { detail: "Server admins only" })
    const a = db.get<AdminRow>("SELECT * FROM platform_admins WHERE id = ?", c.sub)
    if (!a || c.iat < Math.floor(a.tokens_valid_after / 1000)) throw problem(401, "token_invalid")
    return a
  }

  const teamView = async (t: TeamRow) => {
    let accounts: number | null = null
    if (t.status !== "deleting") {
      try {
        accounts = (await registry.open(t.number)).s.users.count()
      } catch {
        accounts = null
      }
    }
    return {
      number: t.number,
      name: t.name,
      status: t.status,
      isDefault: t.number === registry.defaultTeam,
      accounts,
      createdAt: iso(t.created_at),
      ...(t.delete_after ? { deleteAfter: iso(t.delete_after) } : {}),
    }
  }

  const teamParam = (raw: string): TeamRow => {
    const n = Number(raw)
    const t = Number.isInteger(n) ? registry.get(n) : undefined
    if (!t) throw problem(404, "team_not_found")
    return t
  }

  // ---- public ----

  app.get("/api/v1/teams", async () => {
    if (!config.PUBLIC_TEAM_LIST) throw problem(404, "not_found")
    return {
      items: registry.list().filter((t) => t.status === "active").map((t) => ({ number: t.number, name: t.name })),
      defaultTeam: registry.defaultTeam,
    }
  })

  // ---- server admin ----

  app.post("/api/v1/platform/auth/login", async (req) => {
    const body = parse(z.object({ username: z.string().min(1).max(80), password: z.string().min(1).max(200) }), req.body)
    const key = `u:${body.username.toLowerCase()}`
    const ipKey = `ip:${req.ip}`
    limiter.consume(key, ipKey)
    const a = db.get<AdminRow>("SELECT * FROM platform_admins WHERE username = ?", body.username)
    if (!a) {
      await burnPasswordCheck(body.password)
      throw problem(401, "invalid_credentials")
    }
    if (!(await verifyPassword(body.password, a.password_hash))) throw problem(401, "invalid_credentials")
    limiter.reset(key)
    const { token, expiresAt } = await tokens.sign({ sub: a.id, role: "platform", cid: `platform-${a.id}`, sid: "platform" })
    return { accessToken: token, accessExpiresAt: iso(expiresAt), admin: { id: a.id, username: a.username } }
  })

  app.get("/api/v1/platform/me", async (req) => {
    const a = await admin(req)
    return { admin: { id: a.id, username: a.username }, defaultTeam: registry.defaultTeam, deleteGraceDays: config.TEAM_DELETE_GRACE_DAYS, serverTime: iso(clock.now()) }
  })

  app.get("/api/v1/platform/teams", async (req) => {
    await admin(req)
    return { items: await Promise.all(registry.list().map(teamView)) }
  })

  const createTeamBody = z.object({
    number: z.number().int().min(0).max(99999),
    name: z.string().trim().max(80).default(""),
    admin: z
      .object({
        username: z.string().min(2).max(40),
        displayName: z.string().max(60).optional(),
        password: z.string().min(8).max(200).optional(),
        /** tag names, created when missing (features/tags.md) */
        tags: z.array(z.string().trim().min(1).max(24)).max(10).optional(),
        /** older apps: becomes a tag */
        title: z.string().trim().max(40).nullable().optional(),
      })
      .optional(),
  })
  app.post("/api/v1/platform/teams", async (req, reply) => {
    await admin(req)
    const body = parse(createTeamBody, req.body)
    const row = registry.create(body.number, body.name)
    const rt = await registry.open(row.number)
    let first: { user: Record<string, unknown>; passphrase: string | null } | undefined
    if (body.admin) {
      const r = await rt.s.users.create({
        username: body.admin.username,
        displayName: body.admin.displayName ?? "",
        role: "admin",
        tags: rt.s.users.resolveTagNames([...(body.admin.tags ?? []), ...(body.admin.title ? [body.admin.title] : [])]),
        ...(body.admin.password ? { password: body.admin.password } : {}),
      })
      rt.s.settings.userSettings(String(r.user.id))
      // a password the server admin chose isn't echoed back; a generated one is shown once
      first = { user: r.user, passphrase: body.admin.password ? null : r.passphrase }
    }
    reply.status(201)
    return { team: await teamView(row), ...(first ? { admin: first } : {}) }
  })

  app.patch<{ Params: { n: string } }>("/api/v1/platform/teams/:n", async (req) => {
    await admin(req)
    const t = teamParam(req.params.n)
    const body = parse(z.object({ name: z.string().trim().min(1).max(80).optional(), status: z.enum(["active", "suspended"]).optional() }), req.body)
    if (body.status === "suspended" && t.number === registry.defaultTeam)
      throw problem(409, "default_team", { detail: "The default team can't be suspended; change DEFAULT_TEAM first" })
    return { team: await teamView(registry.update(t.number, body)) }
  })

  app.delete<{ Params: { n: string } }>("/api/v1/platform/teams/:n", async (req) => {
    await admin(req)
    const t = teamParam(req.params.n)
    return { team: await teamView(registry.markForDeletion(t.number)) }
  })

  app.post<{ Params: { n: string } }>("/api/v1/platform/teams/:n/accounts", async (req) => {
    await admin(req)
    const t = teamParam(req.params.n)
    if (t.status === "deleting") throw problem(409, "team_suspended")
    const body = parse(bulkUsersBody, req.body)
    const rt = await registry.open(t.number)
    const r = await rt.s.users.createMany(body.accounts, { role: body.role, password: body.password, tagNames: bulkTagNames(body) })
    for (const u of r.created) rt.s.settings.userSettings(String(u.id))
    return r
  })

  /** the team's tag names, for the bulk accounts sheet */
  app.get<{ Params: { n: string } }>("/api/v1/platform/teams/:n/tags", async (req) => {
    await admin(req)
    const t = teamParam(req.params.n)
    const rt = await registry.open(t.number)
    return { items: rt.s.users.tags().map((x) => ({ id: x.id, name: x.name })) }
  })

  app.get<{ Params: { n: string } }>("/api/v1/platform/teams/:n/export", async (req, reply) => {
    await admin(req)
    const t = teamParam(req.params.n)
    const rt = await registry.open(t.number)
    // a consistent snapshot while the team keeps writing
    const dir = mkdtempSync(join(tmpdir(), "vscout-export-"))
    try {
      const file = join(dir, "export.db")
      rt.s.db.raw.prepare("VACUUM INTO ?").run(file)
      const data = readFileSync(file)
      reply.header("Content-Type", "application/vnd.sqlite3")
      reply.header("Content-Disposition", `attachment; filename="vscout-team-${t.number}-${iso(clock.now()).slice(0, 10)}.db"`)
      return reply.send(data)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  await app.ready()
  return app
}
