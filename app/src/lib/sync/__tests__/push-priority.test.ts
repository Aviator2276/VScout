// Upload priority and concurrency (owner, data-layer §7.7): data ops go a few at a time, scouting
// first; robot photos go in their own lane, smallest first, and never hold up a sync run.
import { getResponse, http } from "msw"
import { beforeEach, describe, expect, it } from "vitest"
import { API, setupEngine } from "@/testing/engine"
import { mockBackend } from "@/testing/mocks/mock-backend"
import { writeHandlers } from "@/testing/mocks/handlers/writes"
import { server } from "@/testing/mocks/server"
import { addRobotPhoto } from "../media-writes"
import { createRecord, updateRecord } from "../mutate"
import { DATA_CONCURRENCY, dataOrder, opPriority, uploadOrder } from "../push"

beforeEach(() => mockBackend.reset())

const comment = (body = "Fast") => ({
  eventKey: "2026casj",
  teamNumber: 254,
  body,
  tags: [],
  visibility: "team" as const,
})
const identity = (b: Blob) => Promise.resolve(b)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Logs each request's start and end (method + path) and answers from the mock backend. */
function traceRequests(delayMs = 15) {
  const events: string[] = []
  let inflight = 0
  let maxInflight = 0
  server.use(
    http.all(`${API}/*`, async ({ request }) => {
      const name = `${request.method} ${new URL(request.url).pathname.replace("/api/v1", "")}`
      inflight++
      maxInflight = Math.max(maxInflight, inflight)
      events.push(`start ${name}`)
      await sleep(delayMs)
      const res = await getResponse(writeHandlers, request)
      inflight--
      events.push(`end ${name}`)
      return res
    })
  )
  return { events, max: () => maxInflight }
}

describe("send order", () => {
  it("sends scouting before other writes, and settings last", () => {
    const ops = [
      { entity: "userSettings", seq: 1 },
      { entity: "comment", seq: 2 },
      { entity: "pitScouting", seq: 3 },
      { entity: "message", seq: 4 },
      { entity: "scoutEntry", seq: 5 },
      { entity: "allianceRank", seq: 6 },
    ]
    expect(dataOrder(ops).map((o) => o.entity)).toEqual([
      "pitScouting",
      "scoutEntry",
      "allianceRank",
      "comment",
      "message",
      "userSettings",
    ])
    expect(opPriority({ entity: "scoutEntry" })).toBeLessThan(
      opPriority({ entity: "picklist" })
    )
  })

  it("sends the smallest photo first", () => {
    const ops = [
      { recordId: "big", seq: 1 },
      { recordId: "small", seq: 2 },
      { recordId: "unknown", seq: 3 },
      { recordId: "mid", seq: 4 },
    ]
    const sizes = new Map([
      ["big", 900_000],
      ["small", 40_000],
      ["mid", 300_000],
    ])
    expect(uploadOrder(ops, sizes).map((o) => o.recordId)).toEqual([
      "small",
      "mid",
      "big",
      "unknown",
    ])
  })
})

describe("concurrent data ops", () => {
  it(`keeps up to ${DATA_CONCURRENCY} writes in flight`, async () => {
    const t = setupEngine()
    const trace = traceRequests()
    for (let i = 0; i < 7; i++)
      await createRecord(t.mutateDeps, "comment", comment(`c${i}`))
    const r = await t.engine.syncNow("write", { pushOnly: true })
    expect(r).toMatchObject({ outcome: "ok", sent: 7 })
    expect(trace.max()).toBe(DATA_CONCURRENCY)
    expect(await t.db.outbox.count()).toBe(0)
    t.engine.stop()
  })

  it("still sends one record's ops in order, in the same pass", async () => {
    const t = setupEngine()
    // the first POST fails once: its op is sealed, so the edit below queues a second op for the
    // record instead of merging into the unsent create
    let failed = false
    server.use(
      http.post(`${API}/events/:ek/comments`, ({ request }) => {
        if (failed) return getResponse(writeHandlers, request)
        failed = true
        return new Response(null, { status: 503 })
      })
    )
    const c = await createRecord(t.mutateDeps, "comment", comment("first"))
    await t.engine.syncNow("write", { pushOnly: true })
    expect(await t.db.outbox.count()).toBe(1)
    await updateRecord(t.mutateDeps, "comment", c.id, (cur) => ({
      ...cur,
      body: "second",
    }))
    await createRecord(t.mutateDeps, "comment", comment("other"))
    expect(await t.db.outbox.count()).toBe(3)

    const trace = traceRequests()
    // "manual" clears the backoff left by the 503
    const r = await t.engine.syncNow("manual", { pushOnly: true })
    expect(r.sent).toBe(3)
    const createEnd = trace.events.findIndex(
      (e) => e.startsWith("end POST") && e.includes("comments")
    )
    const updateStart = trace.events.findIndex((e) => e.startsWith("start PUT"))
    expect(createEnd).toBeGreaterThanOrEqual(0)
    expect(updateStart).toBeGreaterThan(createEnd)
    expect(mockBackend.records.get(`comment:${c.id}`)).toMatchObject({
      body: "second",
    })
    t.engine.stop()
  })
})

describe("photo uploads run beside sync, not inside it", () => {
  it("a slow photo doesn't hold up a write made after it", async () => {
    const t = setupEngine()
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    server.use(
      http.post(`${API}/events/:ek/media`, async ({ request }) => {
        await gate
        return getResponse(writeHandlers, request)
      })
    )
    const photoId = await addRobotPhoto(
      t.mutateDeps,
      {
        eventKey: "2026casj",
        teamNumber: 254,
        ownerRecordId: "pit-1",
        file: new Blob(["jpeg-bytes"], { type: "image/jpeg" }),
      },
      identity
    )
    const c = await createRecord(t.mutateDeps, "comment", comment("after"))
    const r = await t.engine.syncNow("write", { pushOnly: true })
    // the run is done and the comment is up while the photo is still uploading
    expect(r).toMatchObject({ outcome: "ok", sent: 1 })
    expect(mockBackend.records.has(`comment:${c.id}`)).toBe(true)
    expect(mockBackend.records.has(`mediaAsset:${photoId}`)).toBe(false)

    release()
    await t.engine.whenUploadsIdle()
    expect(mockBackend.records.has(`mediaAsset:${photoId}`)).toBe(true)
    expect(await t.db.outbox.count()).toBe(0)
    t.engine.stop()
  })
})
