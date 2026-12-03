// Sharing between teams (.plan/features/sharing.md SH-1…SH-10), through the real front door.
import { createServer } from "node:http"
import type { Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { testConfig } from "../../src/config.js"
import { ManualClock } from "../../src/lib/clock.js"
import { createFrontHandler } from "../../src/platform/front.js"
import { buildPlatformApp } from "../../src/platform/platform-app.js"
import { TeamRegistry, openPlatformDb } from "../../src/platform/registry.js"
import { sharedId } from "../../src/platform/sharing.js"
import { EVENT, FakeUpstream, id, scoutEntryBody } from "../helpers.js"

const A = 2276
const B = 1234
const C = 5678

let registry: TeamRegistry
let server: Server
let base: string
let close: () => Promise<void>

beforeEach(async () => {
  const clock = new ManualClock(Date.parse("2026-03-20T16:00:00.000Z"))
  const config = testConfig({
    TEAMS: [
      { number: A, name: "Robo Rams" },
      { number: B, name: "Team 1234" },
      { number: C, name: "Team 5678" },
    ],
  })
  registry = new TeamRegistry(config, openPlatformDb(config), { clock, pushSender: null, fetcher: new FakeUpstream().fetch, log: () => {} })
  registry.ensureFromConfig()
  for (const n of [A, B])
    (await registry.open(n)).s.importer.createManualEvent({ eventKey: EVENT, name: "Silicon Valley Regional", startDate: "2026-03-19", endDate: "2026-03-22" })
  const platformApp = await buildPlatformApp(registry)
  server = createServer(createFrontHandler(registry, platformApp, { trustForwardedHost: false }))
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`
  close = async () => {
    server.closeAllConnections()
    await new Promise<void>((r) => server.close(() => r()))
    await registry.sharing.idle()
    await registry.closeAll()
    await platformApp.close()
    registry.db.close()
  }
})
afterEach(async () => close())

async function call(method: string, path: string, o: { token?: string; team?: number; body?: unknown } = {}) {
  const headers: Record<string, string> = { "x-client-version": "2.0.0" }
  if (o.token) headers.authorization = `Bearer ${o.token}`
  if (o.team !== undefined) headers["x-vscout-team"] = String(o.team)
  if (o.body !== undefined) headers["content-type"] = "application/json"
  if (method !== "GET") headers["idempotency-key"] = id()
  const r = await fetch(`${base}${path}`, { method, headers, ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}) })
  const text = await r.text()
  return { status: r.status, body: text ? JSON.parse(text) : null }
}

async function member(team: number, username: string, role: "admin" | "scouter" = "scouter", tags: string[] = []) {
  const rt = await registry.open(team)
  const password = `pw-${username}-123`
  const u = await rt.s.users.create({ username, displayName: `Person ${username}`, role, password, tags })
  rt.s.settings.userSettings(String(u.user.id))
  const r = await call("POST", "/auth/login", { team, body: { username, password, deviceId: `d-${username}`, deviceName: "t" } })
  expect(r.status).toBe(200)
  return { token: r.body.accessToken as string, id: u.user.id as string }
}

const live = async (team: number, entity: "scoutEntry" | "comment" | "pitScouting", id: string) => (await registry.open(team)).s.store.live(entity, id)

async function shareAToB(kinds: string[] = ["scoutEntry", "comment"]) {
  const a = await member(A, "alex", "admin")
  const b = await member(B, "blake", "admin")
  const offer = await call("POST", "/sharing", { token: a.token, body: { eventKey: EVENT, toTeam: B, kinds } })
  expect(offer.status).toBe(201)
  return { a, b, offer: offer.body as { id: string; status: string } }
}

describe("sharing between teams", () => {
  it("lists only the other teams at this event", async () => {
    const a = await member(A, "alex", "admin")
    const r = await call("GET", `/sharing?eventKey=${EVENT}`, { token: a.token })
    expect(r.status).toBe(200)
    expect(r.body.teams).toEqual([{ number: B, name: "Team 1234" }])
    expect((await call("POST", "/sharing", { token: a.token, body: { eventKey: EVENT, toTeam: C, kinds: ["scoutEntry"] } })).status).toBe(404)
  })

  it("copies nothing until the other team accepts; then copies existing and new data, read-only and without names", async () => {
    const { a, b, offer } = await shareAToB()
    const first = await call("POST", `/events/${EVENT}/scout-entries`, { token: a.token, body: scoutEntryBody() })
    expect(first.status).toBe(201)
    await registry.sharing.idle()
    expect(await live(B, "scoutEntry", sharedId(A, first.body.id))).toBeUndefined()

    const listed = await call("GET", `/sharing?eventKey=${EVENT}`, { token: b.token })
    expect(listed.body.shares).toMatchObject([{ id: offer.id, status: "offered", fromTeam: { number: A, name: "Robo Rams" } }])
    expect((await call("POST", `/sharing/${offer.id}/accept`, { token: a.token })).status).toBe(403)
    expect((await call("POST", `/sharing/${offer.id}/accept`, { token: b.token })).body.status).toBe("active")

    const copy = await live(B, "scoutEntry", sharedId(A, first.body.id))
    expect(copy).toMatchObject({ sourceTeam: A, sourceLabel: "Admin", data: { auto: { scored: 3 } } })
    expect(JSON.stringify(copy)).not.toContain("Person alex")
    expect(copy?.authorId).not.toBe(a.id)

    const second = await call("POST", `/events/${EVENT}/scout-entries`, { token: a.token, body: scoutEntryBody({ matchKey: `${EVENT}_qm2` }) })
    await registry.sharing.idle()
    expect(await live(B, "scoutEntry", sharedId(A, second.body.id))).toMatchObject({ matchKey: `${EVENT}_qm2` })

    // read-only for the receiving team, admins included
    const put = await call("PUT", `/scout-entries/${String(copy?.id)}`, { token: b.token, body: { baseRev: copy?.rev, record: { ...copy, tags: ["x"] } } })
    expect(put.status).toBe(403)
    expect(put.body.code).toBe("shared_read_only")
  })

  it("follows edits and deletes, never copies private notes, and keeps copies after the share ends", async () => {
    const { a, b, offer } = await shareAToB()
    await call("POST", `/sharing/${offer.id}/accept`, { token: b.token })
    const note = await call("POST", `/events/${EVENT}/comments`, { token: a.token, body: { id: id(), teamNumber: 254, body: "secret", visibility: "private" } })
    const open = await call("POST", `/events/${EVENT}/comments`, { token: a.token, body: { id: id(), teamNumber: 254, body: "fast intake" } })
    const entry = await call("POST", `/events/${EVENT}/scout-entries`, { token: a.token, body: scoutEntryBody() })
    await registry.sharing.idle()
    expect(await live(B, "comment", sharedId(A, note.body.id))).toBeUndefined()
    expect(await live(B, "comment", sharedId(A, open.body.id))).toMatchObject({ body: "fast intake", sourceTeam: A })

    await call("PUT", `/comments/${open.body.id}`, { token: a.token, body: { baseRev: 1, record: { ...open.body, body: "fast intake, slow climb" } } })
    await call("DELETE", `/scout-entries/${entry.body.id}?baseRev=1`, { token: a.token })
    await registry.sharing.idle()
    expect(await live(B, "comment", sharedId(A, open.body.id))).toMatchObject({ body: "fast intake, slow climb" })
    expect(await live(B, "scoutEntry", sharedId(A, entry.body.id))).toBeUndefined()

    expect((await call("POST", `/sharing/${offer.id}/end`, { token: b.token })).body.status).toBe("ended")
    const later = await call("POST", `/events/${EVENT}/comments`, { token: a.token, body: { id: id(), teamNumber: 254, body: "after" } })
    await registry.sharing.idle()
    expect(await live(B, "comment", sharedId(A, later.body.id))).toBeUndefined()
    expect(await live(B, "comment", sharedId(A, open.body.id))).toBeDefined()
  })

  it("shares only the chosen kinds; adding a kind copies what exists", async () => {
    const { a, b, offer } = await shareAToB(["scoutEntry"])
    await call("POST", `/sharing/${offer.id}/accept`, { token: b.token })
    const c = await call("POST", `/events/${EVENT}/comments`, { token: a.token, body: { id: id(), teamNumber: 254, body: "hi" } })
    await registry.sharing.idle()
    expect(await live(B, "comment", sharedId(A, c.body.id))).toBeUndefined()
    expect((await call("PATCH", `/sharing/${offer.id}`, { token: b.token, body: { kinds: ["comment"] } })).status).toBe(403)
    expect((await call("PATCH", `/sharing/${offer.id}`, { token: a.token, body: { kinds: ["scoutEntry", "comment"] } })).status).toBe(200)
    expect(await live(B, "comment", sharedId(A, c.body.id))).toMatchObject({ body: "hi" })
  })

  it("needs Manage Sharing: scouters can't, Mentors can, and the copy is labeled with the tag", async () => {
    const rtA = await registry.open(A)
    const mentor = rtA.s.users.tags().find((t) => t.name === "Mentor")
    const sam = await member(A, "sam")
    const mo = await member(A, "mo", "scouter", [String(mentor?.id)])
    expect((await call("GET", `/sharing?eventKey=${EVENT}`, { token: sam.token })).status).toBe(403)
    const b = await member(B, "blake", "admin")
    const offer = await call("POST", "/sharing", { token: mo.token, body: { eventKey: EVENT, toTeam: B, kinds: ["scoutEntry"] } })
    expect(offer.status).toBe(201)
    await call("POST", `/sharing/${String(offer.body.id)}/accept`, { token: b.token })
    const e = await call("POST", `/events/${EVENT}/scout-entries`, { token: mo.token, body: scoutEntryBody() })
    await registry.sharing.idle()
    expect(await live(B, "scoutEntry", sharedId(A, e.body.id))).toMatchObject({ sourceLabel: "Mentor" })
  })

  it("hides a team or an entry for the whole team; guests never get shared data", async () => {
    const { a, b, offer } = await shareAToB()
    await call("POST", `/sharing/${offer.id}/accept`, { token: b.token })
    const e = await call("POST", `/events/${EVENT}/scout-entries`, { token: a.token, body: scoutEntryBody() })
    await registry.sharing.idle()
    const copyId = sharedId(A, e.body.id)
    expect((await call("PUT", "/sharing/hidden-teams", { token: b.token, body: { team: A, hidden: true } })).body.sharingHiddenTeams).toEqual([A])
    expect((await call("PUT", "/sharing/hidden-entries", { token: b.token, body: { entity: "scoutEntry", id: copyId, hidden: true } })).status).toBe(200)
    // a later edit at the source keeps it hidden
    await call("PUT", `/scout-entries/${e.body.id}`, { token: a.token, body: { baseRev: 1, record: { ...e.body, tags: ["defense"] } } })
    await registry.sharing.idle()
    expect(await live(B, "scoutEntry", copyId)).toMatchObject({ sharedHidden: true, tags: ["defense"] })
    // shared copies go only to members (staff audience): guests never get them
    const rtB = await registry.open(B)
    const row = rtB.s.db.get<{ audience: string }>("SELECT audience FROM change_log WHERE record_id = ? ORDER BY seq DESC LIMIT 1", copyId)
    expect(row?.audience).toBe("staff")
  })

  it("can't re-share another team's data", async () => {
    const { a, b, offer } = await shareAToB(["scoutEntry"])
    await call("POST", `/sharing/${offer.id}/accept`, { token: b.token })
    ;(await registry.open(C)).s.importer.createManualEvent({ eventKey: EVENT, name: "SVR", startDate: "2026-03-19", endDate: "2026-03-22" })
    const c = await member(C, "cam", "admin")
    const toC = await call("POST", "/sharing", { token: b.token, body: { eventKey: EVENT, toTeam: C, kinds: ["scoutEntry"] } })
    await call("POST", `/sharing/${String(toC.body.id)}/accept`, { token: c.token })
    const e = await call("POST", `/events/${EVENT}/scout-entries`, { token: a.token, body: scoutEntryBody() })
    await registry.sharing.idle()
    expect(await live(B, "scoutEntry", sharedId(A, e.body.id))).toBeDefined()
    expect(await live(C, "scoutEntry", sharedId(B, sharedId(A, e.body.id)))).toBeUndefined()
  })
})
