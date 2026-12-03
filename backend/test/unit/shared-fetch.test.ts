// Multi-team Phase 3: one upstream request for identical imports from several teams.
import { describe, expect, it } from "vitest"
import { CachedFetcher } from "../../src/imports/http-cache.js"
import { sharedFetcher } from "../../src/imports/shared-fetch.js"
import { Db } from "../../src/db/db.js"
import { ManualClock } from "../../src/lib/clock.js"
import { FakeUpstream } from "../helpers.js"

const URL_A = "https://up.test/a"

function setup() {
  const up = new FakeUpstream()
  up.routes.set(URL_A, { v: 1 })
  const sent: Record<string, string>[] = []
  const inner = (u: string, i: { headers: Record<string, string> }) => {
    sent.push(i.headers)
    return up.fetch(u, i)
  }
  const clock = new ManualClock(0)
  return { up, sent, clock, f: sharedFetcher(inner, clock) }
}

describe("sharedFetcher", () => {
  it("makes concurrent identical requests one upstream request", async () => {
    const { up, f } = setup()
    const rs = await Promise.all([1, 2, 3].map(() => f(URL_A, { headers: { "X-Key": "k" } })))
    expect(up.calls).toHaveLength(1)
    for (const r of rs) expect(await r.json()).toEqual({ v: 1 })
  })

  it("serves a fresh copy for 20 s, then revalidates with its own ETag", async () => {
    const { up, sent, clock, f } = setup()
    await f(URL_A, { headers: {} })
    clock.advance(19_000)
    await f(URL_A, { headers: {} })
    expect(up.calls).toHaveLength(1)
    clock.advance(2_000)
    const r = await f(URL_A, { headers: { "If-None-Match": "a team's own etag" } })
    expect(up.calls).toHaveLength(2)
    expect(sent[1]?.["If-None-Match"]).toMatch(/^"/)
    // the upstream said 304; the team still gets the body
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ v: 1 })
  })

  it("keeps requests with different keys apart and never caches errors", async () => {
    const { up, f } = setup()
    await f(URL_A, { headers: { "X-Key": "a" } })
    await f(URL_A, { headers: { "X-Key": "b" } })
    expect(up.calls).toHaveLength(2)
    const failing = setup()
    failing.up.fail.add(URL_A)
    expect((await failing.f(URL_A, { headers: {} })).status).toBe(500)
    expect((await failing.f(URL_A, { headers: {} })).status).toBe(500)
    expect(failing.up.calls).toHaveLength(2)
  })

  it("lets each team's CachedFetcher see 'unchanged' on a repeat", async () => {
    const { clock, f } = setup()
    const team = new CachedFetcher(new Db(":memory:"), clock, f)
    expect((await team.getJson("T", URL_A, {})).changed).toBe(true)
    clock.advance(60_000)
    expect((await team.getJson("T", URL_A, {})).changed).toBe(false)
  })
})
