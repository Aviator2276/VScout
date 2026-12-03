// Multi-team (.plan/features/multi-team.md MT-A…MT-E): one server, a database per team, routed by
// token, header, host or path. These run the real front dispatcher over HTTP.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import type { IncomingMessage, Server } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { aclFor } from "../../src/auth/acl.js"
import { loadConfig, testConfig } from "../../src/config.js"
import type { Config } from "../../src/config.js"
import { Db } from "../../src/db/db.js"
import { ManualClock } from "../../src/lib/clock.js"
import { createFrontHandler, peekTid, resolveTeam } from "../../src/platform/front.js"
import { buildPlatformApp, ensurePlatformAdmin } from "../../src/platform/platform-app.js"
import { TeamRegistry, openPlatformDb } from "../../src/platform/registry.js"
import { RpcServer } from "../../src/realtime/rpc.js"
import { tbaMatches } from "../fixtures/upstream.js"
import { FakeLink, FakeUpstream, id, scoutEntryBody } from "../helpers.js"

const EK = "2026casj"

interface Env {
  registry: TeamRegistry
  server: Server
  base: string
  clock: ManualClock
  links: Map<number, FakeLink>
  upstream: FakeUpstream
  close: () => Promise<void>
}

async function start(overrides: Partial<Config> = {}): Promise<Env> {
  const clock = new ManualClock(Date.parse("2026-03-20T16:00:00.000Z"))
  const config = testConfig({
    TEAMS: [
      { number: 2276, name: "Robo Rams" },
      { number: 1234, name: "Team 1234" },
    ],
    PLATFORM_ADMIN_USERNAME: "root",
    PLATFORM_ADMIN_PASSWORD: "very-long-secret-1",
    ...overrides,
  })
  const upstream = new FakeUpstream()
  const registry = new TeamRegistry(config, openPlatformDb(config), { clock, pushSender: null, fetcher: upstream.fetch, log: () => {} })
  registry.migrateLegacy()
  registry.ensureFromConfig()
  await ensurePlatformAdmin(registry, config.PLATFORM_ADMIN_USERNAME, config.PLATFORM_ADMIN_PASSWORD)
  const links = new Map<number, FakeLink>()
  for (const rt of await registry.openAll()) {
    const link = new FakeLink()
    rt.s.publisher.attach(link)
    links.set(rt.info.number, link)
  }
  const platformApp = await buildPlatformApp(registry)
  const server = createServer(createFrontHandler(registry, platformApp, { trustForwardedHost: false }))
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`
  return {
    registry,
    server,
    base,
    clock,
    links,
    upstream,
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
      await registry.closeAll()
      await platformApp.close()
      registry.db.close()
    },
  }
}

let env: Env
beforeEach(async () => {
  env = await start()
})
afterEach(async () => env.close())

type Res = { status: number; body: any; headers: Headers }
async function call(method: string, path: string, o: { token?: string; team?: number; host?: string; body?: unknown; key?: string | null } = {}): Promise<Res> {
  const headers: Record<string, string> = { "x-client-version": "2.0.0" }
  if (o.token) headers.authorization = `Bearer ${o.token}`
  if (o.team !== undefined) headers["x-vscout-team"] = String(o.team)
  if (o.host) headers.host = o.host
  if (o.body !== undefined) headers["content-type"] = "application/json"
  if (o.key !== null && method !== "GET") headers["idempotency-key"] = o.key ?? id()
  const r = await fetch(`${env.base}${path}`, { method, headers, ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}) })
  const text = await r.text()
  let body: any = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = text
  }
  return { status: r.status, body, headers: r.headers }
}

/** An account in a team (created directly), signed in through the front door. */
async function member(team: number, username: string, role: "admin" | "scouter" = "scouter") {
  const rt = await env.registry.open(team)
  const password = `pw-${username}-123`
  const u = await rt.s.users.create({ username, displayName: username, role, password })
  rt.s.settings.userSettings(String(u.user.id))
  const r = await call("POST", "/auth/login", { team, key: null, body: { username, password, deviceId: `d-${username}`, deviceName: "t" } })
  expect(r.status).toBe(200)
  return { token: r.body.accessToken as string, userId: u.user.id as string, body: r.body }
}

async function platformToken() {
  const r = await call("POST", "/platform/auth/login", { key: null, body: { username: "root", password: "very-long-secret-1" } })
  expect(r.status).toBe(200)
  return r.body.accessToken as string
}

describe("MT-A server start and teams", () => {
  it("defaults to team 0 when TEAMS is unset", () => {
    const c = loadConfig({ DATA_DIR: ":memory:" })
    expect(c.TEAMS).toEqual([{ number: 0, name: "Default team" }])
  })

  it("creates the TEAMS teams with the first as default; the public list shows them", async () => {
    const r = await call("GET", "/teams")
    expect(r.body).toEqual({ items: [{ number: 1234, name: "Team 1234" }, { number: 2276, name: "Robo Rams" }], defaultTeam: 2276 })
    const meta = await call("GET", "/meta")
    expect(meta.body.team).toEqual({ number: 2276, name: "Robo Rams" })
  })

  it("moves a pre-upgrade database into the default team's folder", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vscout-mt-"))
    try {
      new Db(join(dir, "vscout.db")).close()
      mkdirSync(join(dir, "media"))
      writeFileSync(join(dir, "media", "a.jpg"), "x")
      const reg = new TeamRegistry(testConfig({ DATA_DIR: dir, TEAMS: [{ number: 2276, name: "R" }] }), new Db(":memory:"))
      reg.migrateLegacy()
      expect(existsSync(join(dir, "vscout.db"))).toBe(false)
      expect(existsSync(join(dir, "teams", "2276", "vscout.db"))).toBe(true)
      expect(existsSync(join(dir, "teams", "2276", "media", "a.jpg"))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("MT-B routing and isolation", () => {
  it("keeps each team's data apart, even with the same event key and usernames", async () => {
    for (const t of [2276, 1234]) (await env.registry.open(t)).s.importer.createManualEvent({ eventKey: EK, name: "SVR", startDate: "2026-03-19", endDate: "2026-03-22" })
    const a = await member(2276, "alex")
    const b = await member(1234, "alex")
    expect(a.userId).not.toBe(b.userId)
    const w = await call("POST", `/events/${EK}/scout-entries`, { token: a.token, body: scoutEntryBody({ matchKey: `${EK}_qm1` }) })
    expect(w.status).toBe(201)
    const pull = async (token: string) =>
      (await call("GET", `/sync/changes?scope=${encodeURIComponent(`event:${EK}`)}&entities=scoutEntry&cursors=${encodeURIComponent("{}")}&limit=500`, { token })).body
    expect((await pull(a.token)).changes.map((c: { id: string }) => c.id)).toContain(w.body.id)
    expect((await pull(b.token)).changes).toEqual([])
    // the directory too
    const users = await call("GET", `/sync/changes?scope=user&entities=user&cursors=${encodeURIComponent("{}")}&limit=500`, { token: b.token })
    expect(users.body.changes.map((c: { id: string }) => c.id)).not.toContain(a.userId)
  })

  it("signs tokens with tid and refuses them with another team's header or path", async () => {
    const a = await member(2276, "alex")
    expect(peekTid(a.token)).toBe(2276)
    expect(a.body.team).toEqual({ number: 2276, name: "Robo Rams" })
    expect((await call("GET", "/me", { token: a.token, team: 1234 })).body.code).toBe("team_mismatch")
    expect((await call("GET", "/t/1234/me", { token: a.token })).status).toBe(403)
    expect((await call("GET", "/me", { token: a.token })).body.team.number).toBe(2276)
  })

  it("routes by host when there's no token (team<number>. subdomain, or a forwarded host behind a proxy)", async () => {
    const req = (headers: Record<string, string>, url = "/api/v1/meta") => ({ url, headers }) as unknown as IncomingMessage
    expect(resolveTeam(req({ host: "team1234.vscout.app" }), 2276, false).team).toBe(1234)
    expect(resolveTeam(req({ host: "vscout.app" }), 2276, false).team).toBe(2276)
    expect(resolveTeam(req({ host: "proxy", "x-forwarded-host": "team1234.vscout.app" }), 2276, true).team).toBe(1234)
    expect(resolveTeam(req({ host: "proxy", "x-forwarded-host": "team1234.vscout.app" }), 2276, false).team).toBe(2276)
    // the header beats the host; the path prefix is stripped before routing
    expect(resolveTeam(req({ host: "team1234.vscout.app", "x-vscout-team": "2276" }), 0, false).team).toBe(2276)
    expect(resolveTeam(req({}, "/api/v1/t/1234/media-files/a.jpg?x=1"), 0, false)).toEqual({ team: 1234, url: "/api/v1/media-files/a.jpg?x=1" })
    await member(1234, "kim")
    const r = await call("POST", "/auth/login", { team: 1234, key: null, body: { username: "kim", password: "pw-kim-123", deviceId: "d", deviceName: "t" } })
    expect(r.body.team.number).toBe(1234)
    expect(r.body.mqttTopicRoot).toBe("vscout/t/1234/")
  })

  it("answers 404 for an unknown team and 403 for a suspended one (refresh too)", async () => {
    expect((await call("GET", "/meta", { team: 4242 })).body.code).toBe("team_not_found")
    const k = await member(1234, "kim")
    env.registry.update(1234, { status: "suspended" })
    expect((await call("GET", "/me", { token: k.token })).body.code).toBe("team_suspended")
    expect((await call("POST", "/auth/refresh", { team: 1234, key: null })).body.code).toBe("team_suspended")
    env.registry.update(1234, { status: "active" })
    expect((await call("GET", "/me", { token: k.token })).status).toBe(200)
  })

  it("never accepts one team's guest code for another team", async () => {
    const rt = await env.registry.open(2276)
    rt.s.importer.createManualEvent({ eventKey: EK, name: "SVR", startDate: "2026-03-19", endDate: "2026-03-22" })
    const a = await member(2276, "alex", "admin")
    const cur = rt.s.store.live("eventSettings", EK)
    const put = await call("PUT", `/events/${EK}/settings`, { token: a.token, body: { baseRev: cur?.rev, record: { guestAccess: { enabled: true, code: "K7M2QX" } } } })
    expect(put.status).toBe(200)
    const body = { code: "K7M2QX", deviceId: "g1", deviceName: "tablet" }
    expect((await call("POST", "/auth/guest", { team: 2276, key: null, body })).status).toBe(200)
    expect((await call("POST", "/auth/guest", { team: 1234, key: null, body })).body.code).toBe("invalid_guest_code")
  })

  it("serves a team's media under /t/<team>/", async () => {
    const rt = await env.registry.open(1234)
    expect(rt.s.mediaUrlBase).toBe("https://api.test/api/v1/t/1234/media-files")
    expect((await env.registry.open(2276)).s.mediaUrlBase).toBe("https://api.test/api/v1/media-files")
  })
})

describe("MT-C realtime", () => {
  it("publishes another team's writes under its own topic root", async () => {
    const rt = await env.registry.open(1234)
    rt.s.importer.createManualEvent({ eventKey: EK, name: "SVR", startDate: "2026-03-19", endDate: "2026-03-22" })
    const k = await member(1234, "kim")
    env.links.forEach((l) => l.clear())
    const w = await call("POST", `/events/${EK}/scout-entries`, { token: k.token, body: scoutEntryBody({ matchKey: `${EK}_qm1` }) })
    expect(w.body).toMatchObject({ rev: 1 })
    rt.s.publisher.flush()
    expect(env.links.get(1234)?.messages.length).toBeGreaterThan(0)
    expect(env.links.get(1234)?.messages.every((m) => m.topic.startsWith("vscout/t/1234/"))).toBe(true)
    expect(env.links.get(2276)?.messages).toEqual([])
  })

  it("puts the team root in the token's ACL; the default team keeps vscout/", async () => {
    const k = await member(1234, "kim")
    const acl = JSON.parse(Buffer.from(k.token.split(".")[1] as string, "base64url").toString()).acl as Array<{ topic: string }>
    expect(acl.filter((r) => r.topic !== "#").every((r) => r.topic.startsWith("vscout/t/1234/"))).toBe(true)
    expect(aclFor("u", "scouter").some((r) => r.topic === "vscout/user/u/#")).toBe(true)
  })

  it("answers RPC only on the team's own root, and refuses another team's token", async () => {
    const rt = await env.registry.open(1234)
    const k = await member(1234, "kim")
    const a = await member(2276, "alex")
    const rpc = new RpcServer(rt.s.guard, (o) => rt.app.inject(o), rt.ctx.rpcSecret, Date.now, rt.s.topicRoot)
    const req = (token: string, userId: string, device: string) =>
      Buffer.from(JSON.stringify({ v: 1, id: id(), method: "GET", path: "/me", headers: { authorization: `Bearer ${token}` } }))
    expect(await rpc.handle(`vscout/rpc/req/${k.userId}/d-kim`, req(k.token, k.userId, "d-kim"))).toBeNull()
    const ok = await rpc.handle(`vscout/t/1234/rpc/req/${k.userId}/d-kim`, req(k.token, k.userId, "d-kim"))
    expect(ok?.topic).toBe(`vscout/t/1234/rpc/res/${k.userId}/d-kim`)
    expect(JSON.parse(ok?.payload ?? "{}").status).toBe(200)
    const bad = await rpc.handle(`vscout/t/1234/rpc/req/${a.userId}/d-alex`, req(a.token, a.userId, "d-alex"))
    expect(JSON.parse(bad?.payload ?? "{}").status).toBe(403)
  })
})

describe("MT-D bulk accounts", () => {
  it("creates many accounts with one password, skipping duplicates and bad names", async () => {
    const a = await member(2276, "alex", "admin")
    await member(2276, "taken")
    const r = await call("POST", "/admin/users/bulk", {
      token: a.token,
      body: { role: "scouter", password: "season-2026", tags: ["Pit Crew"], accounts: [{ username: "sam" }, { username: "jo" }, { username: "taken" }, { username: "sam" }, { username: "bad name" }] },
    })
    expect(r.status).toBe(200)
    expect(r.body.created.map((u: { username: string }) => u.username)).toEqual(["sam", "jo"])
    const pit = (await env.registry.open(2276)).s.users.tags().find((t) => t.name === "Pit Crew")
    expect(r.body.created[1].tags).toEqual([pit?.id])
    expect(r.body.skipped).toEqual([
      { username: "taken", code: "username_taken" },
      { username: "sam", code: "duplicate_in_list" },
      { username: "bad name", code: "invalid_username" },
    ])
    for (const u of ["sam", "jo"])
      expect((await call("POST", "/auth/login", { key: null, body: { username: u, password: "season-2026", deviceId: "d", deviceName: "t" } })).status).toBe(200)
  })

  it("is admin-only and needs an 8-character password", async () => {
    const s = await member(2276, "sam")
    const a = await member(2276, "alex", "admin")
    const body = { role: "scouter", password: "season-2026", accounts: [{ username: "x1" }] }
    expect((await call("POST", "/admin/users/bulk", { token: s.token, body })).body.code).toBe("role_required")
    expect((await call("POST", "/admin/users/bulk", { token: a.token, body: { ...body, password: "short" } })).status).toBe(422)
  })
})

describe("MT-E server admin", () => {
  it("can't use team endpoints", async () => {
    const p = await platformToken()
    expect((await call("GET", "/me", { token: p })).body.code).toBe("role_required")
    expect((await call("GET", "/platform/teams", { token: (await member(2276, "alex", "admin")).token })).status).toBe(403)
  })

  it("creates a team with its first admin, who signs in to it", async () => {
    const p = await platformToken()
    const r = await call("POST", "/platform/teams", { token: p, key: null, body: { number: 9999, name: "New", admin: { username: "boss", password: "boss-pass-1" } } })
    expect(r.status).toBe(201)
    expect(r.body.admin.passphrase).toBeNull()
    expect((await call("GET", "/teams")).body.items.map((t: { number: number }) => t.number)).toContain(9999)
    const login = await call("POST", "/auth/login", { team: 9999, key: null, body: { username: "boss", password: "boss-pass-1", deviceId: "d", deviceName: "t" } })
    expect(login.status).toBe(200)
    expect(login.body.user.teamNumber).toBe(9999)
  })

  it("marks a team for deletion, keeps it exportable, then deletes it after the window", async () => {
    const p = await platformToken()
    const k = await member(1234, "kim")
    const del = await call("DELETE", "/platform/teams/1234", { token: p, key: null })
    expect(del.body.team.status).toBe("deleting")
    expect((await call("GET", "/me", { token: k.token })).body.code).toBe("team_suspended")
    const exp = await fetch(`${env.base}/platform/teams/1234/export`, { headers: { authorization: `Bearer ${p}` } })
    expect(exp.status).toBe(200)
    expect((await exp.arrayBuffer()).byteLength).toBeGreaterThan(1000)
    expect(await env.registry.purgeDue()).toEqual([])
    env.clock.advance(31 * 86_400_000)
    expect(await env.registry.purgeDue()).toEqual([1234])
    expect((await call("GET", "/meta", { team: 1234 })).body.code).toBe("team_not_found")
  })

  it("refuses to suspend or delete the default team", async () => {
    const p = await platformToken()
    expect((await call("PATCH", "/platform/teams/2276", { token: p, key: null, body: { status: "suspended" } })).body.code).toBe("default_team")
    expect((await call("DELETE", "/platform/teams/2276", { token: p, key: null })).body.code).toBe("default_team")
  })
})

describe("MT-F closing idle teams", () => {
  it("never closes teams kept in memory", async () => {
    env.clock.advance(60 * 60_000)
    expect(await env.registry.closeIdle(30 * 60_000)).toEqual([])
  })

  it("closes an idle team (never the default or one with a live event); it reopens with its data", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vscout-mt-"))
    await env.close()
    env = await start({ DATA_DIR: dir, TEAMS: [{ number: 2276, name: "Robo Rams" }, { number: 1234, name: "Team 1234" }, { number: 5678, name: "Team 5678" }] })
    try {
      const a = await member(1234, "casey")
      ;(await env.registry.open(5678)).s.importer.track(EK, true)
      env.clock.advance(31 * 60_000)
      const first = await env.registry.open(1234)
      expect(await env.registry.closeIdle(30 * 60_000)).toEqual([])
      env.clock.advance(31 * 60_000)
      expect(await env.registry.closeIdle(30 * 60_000)).toEqual([1234])
      // the next request reopens it, and the account is still there
      expect(a.userId).toBeTruthy()
      const again = await call("POST", "/auth/login", { team: 1234, key: null, body: { username: "casey", password: "pw-casey-123", deviceId: "d-casey", deviceName: "t" } })
      expect(again.status).toBe(200)
      expect((await call("GET", "/me", { token: again.body.accessToken })).status).toBe(200)
      expect(await env.registry.open(1234)).not.toBe(first)
    } finally {
      await env.close()
      env = await start()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("MT-G shared imports (Phase 3)", () => {
  it("two teams importing the same event make one upstream request; each gets the data", async () => {
    await env.close()
    env = await start({ TBA_API_KEY: "tba-test" })
    const url = `https://www.thebluealliance.com/api/v3/event/${EK}/matches`
    env.upstream.routes.set(url, tbaMatches())
    const [a, b] = [await env.registry.open(2276), await env.registry.open(1234)]
    const counts = await Promise.all([a.s.importer.run("matches", EK), b.s.importer.run("matches", EK)])
    expect(counts[0]).toBeGreaterThan(0)
    expect(counts[1]).toBe(counts[0])
    expect(env.upstream.calls.filter((c) => c === url)).toHaveLength(1)
  })
})
