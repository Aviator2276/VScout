// Tags (.plan/features/tags.md TG-1…TG-8).
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { harness } from "../helpers.js"
import type { Harness, Session } from "../helpers.js"

let h: Harness
let sam: Session
beforeEach(async () => {
  h = await harness()
  sam = await h.user("sam")
})
afterEach(async () => h.close())

const settings = () => h.s.store.live("teamSettings", "team") as unknown as { rev: number; tags: { id: string; name: string; permissions: string[] }[] }

async function putTags(tags: unknown, as: Session = h.admin) {
  return h.req({ method: "PUT", url: "/api/v1/team-settings", as, body: { baseRev: settings().rev, record: { teamNumber: 2276, tags } } })
}

describe("tags", () => {
  it("starts with a Mentor tag that can manage sharing", () => {
    expect(settings().tags).toEqual([{ id: expect.any(String), name: "Mentor", permissions: ["manageSharing"] }])
  })

  it("adds a tag; a name that differs only in case is refused", async () => {
    const r = await putTags([...settings().tags, { id: "pit", name: "Pit Crew", permissions: [] }])
    expect(r.status).toBe(200)
    expect(settings().tags.map((t) => t.name)).toEqual(["Mentor", "Pit Crew"])
    const dup = await putTags([...settings().tags, { id: "pit2", name: "pit crew", permissions: [] }])
    expect(dup.status).toBe(422)
    expect(dup.body.errors[0]).toMatchObject({ code: "tag_name_taken", message: "A tag with this name already exists." })
  })

  it("is admin-only", async () => {
    expect((await putTags([], sam)).status).toBe(403)
    const r = await h.req({ method: "PATCH", url: `/api/v1/admin/users/${sam.userId}`, as: sam, body: { tags: [] } })
    expect(r.status).toBe(403)
  })

  it("gives a person tags; their tags decide their permissions", async () => {
    const mentor = settings().tags[0]!
    expect(h.s.users.can(sam.userId, "manageSharing")).toBe(false)
    const r = await h.req({ method: "PATCH", url: `/api/v1/admin/users/${sam.userId}`, as: h.admin, body: { tags: [mentor.id] } })
    expect(r.status).toBe(200)
    expect(r.body.tags).toEqual([mentor.id])
    expect(h.s.users.can(sam.userId, "manageSharing")).toBe(true)
    expect(h.s.users.can(h.admin.userId, "manageSharing")).toBe(true)
    expect(h.s.users.withTag(mentor.id).map((u) => u.username)).toEqual(["sam"])
    const bad = await h.req({ method: "PATCH", url: `/api/v1/admin/users/${sam.userId}`, as: h.admin, body: { tags: ["nope"] } })
    expect(bad.status).toBe(422)
  })

  it("deleting a tag removes it from everyone", async () => {
    const mentor = settings().tags[0]!
    await h.req({ method: "PATCH", url: `/api/v1/admin/users/${sam.userId}`, as: h.admin, body: { tags: [mentor.id] } })
    expect((await putTags([])).status).toBe(200)
    expect(h.s.users.record(sam.userId)?.tags).toEqual([])
    expect(h.s.users.can(sam.userId, "manageSharing")).toBe(false)
  })

  it("bulk accounts create missing tags by name and reuse existing ones (any case)", async () => {
    const r = await h.req({
      method: "POST",
      url: "/api/v1/admin/users/bulk",
      as: h.admin,
      body: { password: "season-2026", tags: ["mentor", "Pit Crew"], accounts: [{ username: "jo" }] },
    })
    expect(r.status).toBe(200)
    const [mentor, pit] = settings().tags
    expect(pit).toMatchObject({ name: "Pit Crew", permissions: [] })
    expect(r.body.created[0].tags).toEqual([mentor!.id, pit!.id])
  })

  it("an older app's title becomes a tag", async () => {
    const r = await h.req({ method: "PATCH", url: `/api/v1/admin/users/${sam.userId}`, as: h.admin, body: { title: "Drive Coach" } })
    const coach = settings().tags.find((t) => t.name === "Drive Coach")
    expect(r.body.tags).toEqual([coach?.id])
  })

  it("upgrades titles to tags once", () => {
    h.s.db.run("UPDATE users SET title = 'MENTOR' WHERE id = ?", sam.userId)
    h.s.db.run("UPDATE users SET title = 'Pit Crew' WHERE id = ?", h.admin.userId)
    const cur = settings()
    const { tags: _drop, ...rest } = cur as unknown as Record<string, unknown>
    h.s.store.tx(() => h.s.store.put("teamSettings", { ...rest, id: "team", rev: cur.rev + 1 } as never, { source: "system" }))
    h.s.users.migrateTitles()
    const [mentor, pit] = settings().tags
    expect(mentor).toMatchObject({ name: "Mentor", permissions: ["manageSharing"] })
    expect(h.s.users.record(sam.userId)?.tags).toEqual([mentor!.id])
    expect(h.s.users.record(h.admin.userId)?.tags).toEqual([pit!.id])
    expect(h.s.users.byId(sam.userId)?.title).toBeNull()
    const rev = settings().rev
    h.s.users.migrateTitles()
    expect(settings().rev).toBe(rev)
  })

  it("sign-in returns the person's tags", async () => {
    const mentor = settings().tags[0]!
    await h.req({ method: "PATCH", url: `/api/v1/admin/users/${sam.userId}`, as: h.admin, body: { tags: [mentor.id] } })
    const me = await h.req({ method: "GET", url: "/api/v1/me", as: sam })
    expect(me.body.user.tags).toEqual([mentor.id])
  })
})
