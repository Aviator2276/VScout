// Sharing between teams (.plan/features/sharing.md SH-1…SH-11). A share is from one team to
// another for one event. The receiving team accepts it; then the sender's data is copied into the
// receiver's database as read-only records (sourceTeam, sourceLabel), and later edits and deletes
// follow. Ending a share stops new data; copies stay. Each team keeps its own database.
import { createHash } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import type { Db } from "../db/db.js"
import { OWNED } from "../domain/entities.js"
import type { EntityName, Rec } from "../domain/entities.js"
import type { CommittedBatch } from "../domain/store.js"
import { iso } from "../lib/clock.js"
import type { Clock } from "../lib/clock.js"
import { uuidv7 } from "../lib/ids.js"
import { problem } from "../lib/problem.js"
import type { Services } from "../services.js"

export const SHARE_KINDS = ["scoutEntry", "pitScouting", "postScouting", "comment"] as const
export type ShareKind = (typeof SHARE_KINDS)[number]
export const shareKinds = z.array(z.enum(SHARE_KINDS)).min(1).max(SHARE_KINDS.length)

/** The entity a kind copies; pit scouting brings its robot photos. */
const KIND_ENTITIES: Record<ShareKind, EntityName[]> = {
  scoutEntry: ["scoutEntry"],
  pitScouting: ["pitScouting", "mediaAsset"],
  postScouting: ["postScouting"],
  comment: ["comment"],
}
const ENTITY_KIND = new Map<EntityName, ShareKind>(
  SHARE_KINDS.flatMap((k) => KIND_ENTITIES[k].map((e) => [e, k] as const))
)

export const SHARING_MIGRATION = `
  CREATE TABLE shares (
    id TEXT PRIMARY KEY,
    from_team INTEGER NOT NULL,
    to_team INTEGER NOT NULL,
    event_key TEXT NOT NULL,
    kinds TEXT NOT NULL,
    status TEXT NOT NULL,          -- offered | active | declined | ended
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (from_team, to_team, event_key)
  );
`

type ShareStatus = "offered" | "active" | "declined" | "ended"

interface ShareRow {
  id: string
  from_team: number
  to_team: number
  event_key: string
  kinds: string
  status: ShareStatus
  created_at: number
  updated_at: number
}

export interface ShareView {
  id: string
  eventKey: string
  fromTeam: { number: number; name: string }
  toTeam: { number: number; name: string }
  kinds: ShareKind[]
  status: ShareStatus
  createdAt: string
  updatedAt: string
}

/** What a team's routes see: the sharing of that one team. */
export interface SharingPort {
  /** this team's number */
  readonly team: number
  teams(eventKey: string): Promise<Array<{ number: number; name: string }>>
  list(eventKey: string): ShareView[]
  offer(eventKey: string, toTeam: number, kinds: ShareKind[]): Promise<ShareView>
  setKinds(id: string, kinds: ShareKind[]): Promise<ShareView>
  accept(id: string): Promise<ShareView>
  decline(id: string): ShareView
  end(id: string): ShareView
}

/** The registry pieces sharing needs (kept narrow so tests can fake it). */
export interface SharingHost {
  db: Db
  clock: Clock
  teamName(number: number): string | null
  teamActive(number: number): boolean
  teamNumbers(): number[]
  services(number: number): Promise<Services>
  log(msg: string, data?: unknown): void
}

/** A stable id for a copy, shaped like a UUID: the same source record always maps to it. */
export function sharedId(team: number, id: string): string {
  const h = createHash("sha256").update(`vscout-share:${team}:${id}`).digest("hex")
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`
}

export class Sharing {
  /** copies run in order, one at a time; idle() waits for them (tests, shutdown) */
  private chain: Promise<void> = Promise.resolve()
  private detach = new Map<number, () => void>()

  constructor(private host: SharingHost) {}

  idle(): Promise<void> {
    return this.chain
  }

  port(team: number): SharingPort {
    return {
      team,
      teams: (ek) => this.teams(team, ek),
      list: (ek) => this.list(team, ek),
      offer: (ek, to, kinds) => this.offer(team, ek, to, kinds),
      setKinds: (id, kinds) => this.setKinds(team, id, kinds),
      accept: (id) => this.accept(team, id),
      decline: (id) => this.decide(team, id, "declined"),
      end: (id) => this.end(team, id),
    }
  }

  /** Follow a team's writes (called when its runtime opens). */
  attach(team: number, s: Services) {
    this.detach.get(team)?.()
    this.detach.set(
      team,
      s.store.onCommit((batch) => this.onCommit(team, s, batch))
    )
  }

  release(team: number) {
    this.detach.get(team)?.()
    this.detach.delete(team)
  }

  // ---- reads ---------------------------------------------------------------------------------

  private row(id: string): ShareRow | undefined {
    return this.host.db.get<ShareRow>("SELECT * FROM shares WHERE id = ?", id)
  }

  private view(r: ShareRow): ShareView {
    return {
      id: r.id,
      eventKey: r.event_key,
      fromTeam: { number: r.from_team, name: this.host.teamName(r.from_team) ?? "" },
      toTeam: { number: r.to_team, name: this.host.teamName(r.to_team) ?? "" },
      kinds: kindsOf(r),
      status: r.status,
      createdAt: iso(r.created_at),
      updatedAt: iso(r.updated_at),
    }
  }

  list(team: number, eventKey: string): ShareView[] {
    return this.host.db
      .all<ShareRow>(
        "SELECT * FROM shares WHERE event_key = ? AND (from_team = ? OR to_team = ?) AND status IN ('offered', 'active') ORDER BY created_at",
        eventKey,
        team,
        team
      )
      .map((r) => this.view(r))
  }

  /** Other active teams on this server that have the event. */
  async teams(team: number, eventKey: string): Promise<Array<{ number: number; name: string }>> {
    const out: Array<{ number: number; name: string }> = []
    for (const n of this.host.teamNumbers()) {
      if (n === team || !this.host.teamActive(n)) continue
      const s = await this.host.services(n)
      if (s.store.live("event", eventKey)) out.push({ number: n, name: this.host.teamName(n) ?? "" })
    }
    return out
  }

  // ---- changes -------------------------------------------------------------------------------

  private async offer(team: number, eventKey: string, toTeam: number, kinds: ShareKind[]): Promise<ShareView> {
    if (toTeam === team) throw problem(422, "validation_failed", { errors: [{ path: "toTeam", code: "same_team" }] })
    if (!(await this.teams(team, eventKey)).some((t) => t.number === toTeam))
      throw problem(404, "team_not_found", { detail: "That team isn't at this event on this server" })
    const now = this.host.clock.now()
    const existing = this.host.db.get<ShareRow>(
      "SELECT * FROM shares WHERE from_team = ? AND to_team = ? AND event_key = ?",
      team,
      toTeam,
      eventKey
    )
    if (existing && (existing.status === "offered" || existing.status === "active"))
      throw problem(409, "already_shared", { current: this.view(existing) })
    const id = existing?.id ?? uuidv7(now)
    this.host.db.run(
      `INSERT INTO shares (id, from_team, to_team, event_key, kinds, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'offered', ?, ?)
       ON CONFLICT(from_team, to_team, event_key) DO UPDATE SET kinds = excluded.kinds, status = 'offered', updated_at = excluded.updated_at`,
      id,
      team,
      toTeam,
      eventKey,
      JSON.stringify(unique(kinds)),
      now,
      now
    )
    return this.view(this.mustRow(id))
  }

  private async setKinds(team: number, id: string, kinds: ShareKind[]): Promise<ShareView> {
    const r = this.mustRow(id)
    if (r.from_team !== team) throw problem(403, "forbidden", { detail: "Only the sharing team changes what it shares" })
    if (r.status !== "offered" && r.status !== "active") throw problem(409, "share_ended")
    const before = kindsOf(r)
    this.host.db.run("UPDATE shares SET kinds = ?, updated_at = ? WHERE id = ?", JSON.stringify(unique(kinds)), this.host.clock.now(), id)
    const next = this.mustRow(id)
    const added = kindsOf(next).filter((k) => !before.includes(k))
    if (next.status === "active" && added.length) await this.backfill(next, added)
    return this.view(next)
  }

  private async accept(team: number, id: string): Promise<ShareView> {
    this.decideRow(team, id)
    this.host.db.run("UPDATE shares SET status = 'active', updated_at = ? WHERE id = ?", this.host.clock.now(), id)
    const next = this.mustRow(id)
    await this.backfill(next, kindsOf(next))
    return this.view(next)
  }

  private decide(team: number, id: string, status: "declined"): ShareView {
    this.decideRow(team, id)
    this.host.db.run("UPDATE shares SET status = ?, updated_at = ? WHERE id = ?", status, this.host.clock.now(), id)
    return this.view(this.mustRow(id))
  }

  /** Either team ends it; an unanswered offer is withdrawn the same way. */
  private end(team: number, id: string): ShareView {
    const r = this.mustRow(id)
    if (r.from_team !== team && r.to_team !== team) throw problem(404, "not_found")
    if (r.status === "offered" || r.status === "active")
      this.host.db.run("UPDATE shares SET status = 'ended', updated_at = ? WHERE id = ?", this.host.clock.now(), id)
    return this.view(this.mustRow(id))
  }

  private decideRow(team: number, id: string): ShareRow {
    const r = this.mustRow(id)
    if (r.to_team !== team) throw problem(r.from_team === team ? 403 : 404, r.from_team === team ? "forbidden" : "not_found")
    if (r.status !== "offered") throw problem(409, "share_not_offered", { current: this.view(r) })
    return r
  }

  private mustRow(id: string): ShareRow {
    const r = this.row(id)
    if (!r) throw problem(404, "not_found")
    return r
  }

  // ---- copying -------------------------------------------------------------------------------

  private activeFrom(team: number, eventKey: string, kind: ShareKind): ShareRow[] {
    return this.host.db
      .all<ShareRow>("SELECT * FROM shares WHERE from_team = ? AND event_key = ? AND status = 'active'", team, eventKey)
      .filter((r) => kindsOf(r).includes(kind))
  }

  private onCommit(team: number, s: Services, batch: CommittedBatch) {
    for (const { envelope: env } of batch.changes) {
      const kind = ENTITY_KIND.get(env.entity)
      if (!kind || !env.eventKey) continue
      // never pass on another team's data
      if (env.data && env.data.sourceTeam !== undefined) continue
      const shares = this.activeFrom(team, env.eventKey, kind)
      if (!shares.length) continue
      const rec = env.op === "upsert" ? env.data : undefined
      for (const share of shares)
        this.enqueue(async () => {
          const to = await this.host.services(share.to_team)
          if (rec) this.copy(team, s, to, env.entity, rec)
          else this.remove(team, to, env.entity, env.id)
        })
    }
  }

  private enqueue(task: () => Promise<void>) {
    this.chain = this.chain.then(task).catch((e: unknown) => this.host.log("sharing: a copy failed", e))
  }

  private async backfill(share: ShareRow, kinds: ShareKind[]) {
    const from = await this.host.services(share.from_team)
    const to = await this.host.services(share.to_team)
    for (const kind of kinds)
      for (const entity of KIND_ENTITIES[kind])
        for (const rec of from.store.listLive(entity, share.event_key)) {
          if (rec.sourceTeam !== undefined) continue
          this.copy(share.from_team, from, to, entity, rec)
        }
  }

  /** Writes (or updates) the receiver's read-only copy of one record. */
  private copy(fromTeam: number, from: Services, to: Services, entity: EntityName, rec: Rec) {
    // private notes never leave the author (SH-2)
    if (entity === "comment" && rec.visibility === "private") return this.remove(fromTeam, to, entity, rec.id)
    const id = sharedId(fromTeam, rec.id)
    const { updatedBy: _u, ...data } = rec
    const author = typeof rec.authorId === "string" ? rec.authorId : null
    const copy: Rec = {
      ...data,
      id,
      authorId: sharedId(fromTeam, `author:${author ?? ""}`),
      sourceTeam: fromTeam,
      sourceLabel: author ? authorLabel(from, author) : "Scouter",
      rev: 0,
    }
    if (typeof rec.parentId === "string") copy.parentId = sharedId(fromTeam, rec.parentId)
    if (Array.isArray(rec.photos)) copy.photos = rec.photos.map((p) => sharedId(fromTeam, String(p)))
    if (entity === "mediaAsset") Object.assign(copy, copyMedia(from, to, rec, id))
    to.store.tx(() => {
      const before = to.store.get(entity, id)
      if (before?.data.sharedHidden === true) copy.sharedHidden = true
      copy.rev = (before?.rev ?? 0) + 1
      copy.updatedAt = iso(to.store.now())
      const def = Object.values(OWNED).find((d) => d.entity === entity)
      to.store.put(entity, copy, { source: "system", naturalKey: def?.naturalKey?.(copy) ?? null })
    })
  }

  private remove(fromTeam: number, to: Services, entity: EntityName, sourceId: string) {
    const id = sharedId(fromTeam, sourceId)
    to.store.tx(() => {
      const current = to.store.get(entity, id)
      if (!current || current.deleted) return
      to.store.remove(entity, current.data, current.rev + 1, { source: "system" })
    })
  }
}

/** "Mentor" (the person's first tag) or their role (SH-5). Names never leave the team. */
function authorLabel(s: Services, userId: string): string {
  const u = s.users.byId(userId)
  if (!u) return "Scouter"
  const mine = new Set((s.users.record(userId)?.tags as string[] | undefined) ?? [])
  const tag = s.users.tags().find((t) => mine.has(t.id))
  if (tag) return tag.name
  return u.role === "admin" ? "Admin" : "Scouter"
}

/** Copies a robot photo's files into the receiver's media folder; returns its new URLs. */
function copyMedia(from: Services, to: Services, rec: Rec, id: string): Partial<Rec> {
  const out: Partial<Rec> = {}
  mkdirSync(to.mediaDir, { recursive: true })
  for (const field of ["url", "thumbUrl"] as const) {
    const url = rec[field]
    if (typeof url !== "string") continue
    const file = url.split("/").pop() ?? ""
    const name = file.replace(String(rec.id), id)
    const src = join(from.mediaDir, file)
    if (existsSync(src)) copyFileSync(src, join(to.mediaDir, name))
    out[field] = `${to.mediaUrlBase}/${name}`
  }
  return out
}

function kindsOf(r: ShareRow): ShareKind[] {
  try {
    const v: unknown = JSON.parse(r.kinds)
    return Array.isArray(v) ? v.filter((k): k is ShareKind => (SHARE_KINDS as readonly string[]).includes(String(k))) : []
  } catch {
    return []
  }
}

function unique<T>(xs: readonly T[]): T[] {
  return [...new Set(xs)]
}
