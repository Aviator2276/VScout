// Multi-team (features/multi-team.md): the server-wide database (teams, server admins, shared keys)
// and the registry of team runtimes. Each team is today's single-team server pointed at its own
// folder: its own Services, its own Fastify app, its own scheduler. The front dispatcher
// (front.ts) picks the team for each request.
import { SHARING_MIGRATION, Sharing } from "./sharing.js"
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs"
import { join } from "node:path"
import type { FastifyInstance } from "fastify"
import { buildApp } from "../app.js"
import type { Ctx } from "../app.js"
import type { Config } from "../config.js"
import { defaultTeam } from "../config.js"
import { sharedFetcher } from "../imports/shared-fetch.js"
import { Db } from "../db/db.js"
import type { Clock } from "../lib/clock.js"
import { systemClock } from "../lib/clock.js"
import { problem } from "../lib/problem.js"
import type { MqttLink } from "../realtime/publisher.js"
import { createServices } from "../services.js"
import type { ServiceOverrides, Services, TeamInfo } from "../services.js"

export const PLATFORM_MIGRATIONS: string[] = [
  `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE teams (
    number INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',   -- active | suspended | deleting
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    delete_after INTEGER
  );

  CREATE TABLE platform_admins (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    tokens_valid_after INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  `,
  // sharing between teams (features/sharing.md)
  SHARING_MIGRATION,
]

export type TeamStatus = "active" | "suspended" | "deleting"

export interface TeamRow {
  number: number
  name: string
  status: TeamStatus
  created_at: number
  updated_at: number
  delete_after: number | null
}

export interface TeamRuntime {
  info: TeamInfo
  s: Services
  app: FastifyInstance
  ctx: Ctx
}

export function openPlatformDb(config: Config): Db {
  return new Db(config.DATA_DIR === ":memory:" ? ":memory:" : join(config.DATA_DIR, "platform.db"), PLATFORM_MIGRATIONS)
}

export class TeamRegistry {
  private runtimes = new Map<number, Promise<TeamRuntime>>()
  /** when each open team last served a request (closeIdle) */
  private lastUsed = new Map<number, number>()
  private link: MqttLink | null = null
  private jobsStarted = false
  readonly clock: Clock
  readonly defaultTeam: number
  readonly sharing: Sharing

  constructor(
    readonly config: Config,
    readonly db: Db,
    private overrides: ServiceOverrides = {}
  ) {
    this.clock = overrides.clock ?? systemClock
    this.defaultTeam = defaultTeam(config)
    this.sharing = new Sharing({
      db,
      clock: this.clock,
      teamName: (n) => this.get(n)?.name ?? null,
      teamActive: (n) => this.get(n)?.status === "active",
      teamNumbers: () => this.list().map((t) => t.number),
      services: async (n) => (await this.open(n)).s,
      log: (m, d) => (overrides.log ?? ((msg: string, data?: unknown) => console.log(`[vscout] ${msg}`, data ?? "")))(m, d),
    })
    // one upstream request per event for all teams (Phase 3)
    this.overrides = { ...overrides, fetcher: sharedFetcher(overrides.fetcher ?? ((u, i) => fetch(u, i)), this.clock) }
  }

  // ---- the team list (platform.db) ---------------------------------------------------------

  list(): TeamRow[] {
    return this.db.all<TeamRow>("SELECT * FROM teams ORDER BY number")
  }

  get(number: number): TeamRow | undefined {
    return this.db.get<TeamRow>("SELECT * FROM teams WHERE number = ?", number)
  }

  /** Teams named in TEAMS exist after this; teams not named are left alone (MT-3). */
  ensureFromConfig() {
    const now = this.clock.now()
    for (const t of this.config.TEAMS)
      this.db.run("INSERT OR IGNORE INTO teams (number, name, status, created_at, updated_at) VALUES (?, ?, 'active', ?, ?)", t.number, t.name, now, now)
  }

  /**
   * A pre-multi-team DATA_DIR/vscout.db (and its media) becomes the default team's (MT-11). Runs
   * before any database is opened; renames, never copies, so it's instant and can't half-finish.
   */
  migrateLegacy(log: (m: string) => void = () => {}) {
    const dir = this.config.DATA_DIR
    if (dir === ":memory:") return
    const legacy = join(dir, "vscout.db")
    const target = this.teamDir(this.defaultTeam)
    if (!existsSync(legacy) || existsSync(join(target, "vscout.db"))) return
    mkdirSync(target, { recursive: true, mode: 0o700 })
    for (const f of ["vscout.db", "vscout.db-wal", "vscout.db-shm"]) if (existsSync(join(dir, f))) renameSync(join(dir, f), join(target, f))
    if (existsSync(join(dir, "media")) && !existsSync(join(target, "media"))) renameSync(join(dir, "media"), join(target, "media"))
    log(`moved the single-team database into ${target} (team ${this.defaultTeam})`)
  }

  teamDir(number: number): string {
    return this.config.DATA_DIR === ":memory:" ? ":memory:" : join(this.config.DATA_DIR, "teams", String(number))
  }

  create(number: number, name: string): TeamRow {
    if (!Number.isInteger(number) || number < 0 || number > 99999) throw problem(422, "validation_failed", { errors: [{ path: "number", code: "invalid" }] })
    if (this.get(number)) throw problem(409, "team_exists", { current: null })
    const now = this.clock.now()
    this.db.run("INSERT INTO teams (number, name, status, created_at, updated_at) VALUES (?, ?, 'active', ?, ?)", number, name.trim() || `Team ${number}`, now, now)
    return this.get(number) as TeamRow
  }

  update(number: number, patch: { name?: string; status?: "active" | "suspended" }): TeamRow {
    const t = this.get(number)
    if (!t) throw problem(404, "team_not_found")
    const name = patch.name?.trim() || t.name
    const status = patch.status ?? t.status
    // reactivating a team marked for deletion cancels the deletion
    const deleteAfter = status === "active" ? null : t.delete_after
    this.db.run("UPDATE teams SET name = ?, status = ?, delete_after = ?, updated_at = ? WHERE number = ?", name, status, deleteAfter, this.clock.now(), number)
    void this.runtimes.get(number)?.then((r) => {
      r.info.name = name
    })
    return this.get(number) as TeamRow
  }

  /** Members are locked out now; the files go after the grace period (MT-14). */
  markForDeletion(number: number): TeamRow {
    const t = this.get(number)
    if (!t) throw problem(404, "team_not_found")
    if (number === this.defaultTeam) throw problem(409, "default_team", { detail: "The default team can't be deleted; change DEFAULT_TEAM first" })
    const after = this.clock.now() + this.config.TEAM_DELETE_GRACE_DAYS * 86_400_000
    this.db.run("UPDATE teams SET status = 'deleting', delete_after = ?, updated_at = ? WHERE number = ?", after, this.clock.now(), number)
    return this.get(number) as TeamRow
  }

  /** Deletes teams whose grace period ended. Returns the numbers deleted. */
  async purgeDue(): Promise<number[]> {
    const due = this.db.all<TeamRow>("SELECT * FROM teams WHERE status = 'deleting' AND delete_after IS NOT NULL AND delete_after <= ?", this.clock.now())
    const done: number[] = []
    for (const t of due) {
      await this.close(t.number)
      const dir = this.teamDir(t.number)
      if (dir !== ":memory:") rmSync(dir, { recursive: true, force: true })
      this.db.run("DELETE FROM teams WHERE number = ?", t.number)
      done.push(t.number)
    }
    return done
  }

  /** Throws the problem a request for this team gets when it can't be served. */
  assertServable(number: number): TeamRow {
    const t = this.get(number)
    if (!t) throw problem(404, "team_not_found", { detail: `No team ${number} on this server` })
    if (t.status !== "active") throw problem(403, "team_suspended", { detail: "This team's access is paused; contact the server admin" })
    return t
  }

  // ---- team runtimes -----------------------------------------------------------------------

  /** The team's services and app, opened on first use. */
  open(number: number): Promise<TeamRuntime> {
    this.lastUsed.set(number, this.clock.now())
    let r = this.runtimes.get(number)
    if (!r) {
      r = this.build(number)
      this.runtimes.set(number, r)
      r.catch(() => this.runtimes.delete(number))
    }
    return r
  }

  private async build(number: number): Promise<TeamRuntime> {
    const row = this.get(number)
    if (!row) throw problem(404, "team_not_found")
    const info: TeamInfo = { number, name: row.name, isDefault: number === this.defaultTeam }
    const s = createServices(this.config, {
      ...this.overrides,
      team: info,
      teamDir: this.teamDir(number),
      keyDb: this.db,
      sharing: this.sharing.port(number),
    })
    this.sharing.attach(number, s)
    const { app, ctx } = await buildApp(s)
    await app.ready()
    if (this.link) s.publisher.attach(this.link)
    if (this.jobsStarted) s.scheduler.start()
    return { info, s, app, ctx }
  }

  async openAll(): Promise<TeamRuntime[]> {
    return Promise.all(this.list().filter((t) => t.status !== "deleting").map((t) => this.open(t.number)))
  }

  /** Runtimes already open (no new ones). */
  async opened(): Promise<TeamRuntime[]> {
    const out: TeamRuntime[] = []
    for (const r of this.runtimes.values()) {
      try {
        out.push(await r)
      } catch {
        // a team that failed to open has nothing to stop
      }
    }
    return out
  }

  attachMqtt(link: MqttLink) {
    this.link = link
    void this.opened().then((rs) => rs.forEach((r) => r.s.publisher.attach(link)))
  }

  async startJobs() {
    this.jobsStarted = true
    for (const r of await this.opened()) r.s.scheduler.start()
  }

  /**
   * Closes teams nobody has used for `idleMs` (TEAM_IDLE_CLOSE_MINUTES), so a server with many
   * teams keeps only the busy ones open. Never the default team, a team with a live event (its
   * match reminders and imports run from its scheduler) or a team with open SSE streams. A closed
   * team reopens on its next request, and its jobs catch up on that first tick. Returns the
   * numbers closed.
   */
  async closeIdle(idleMs: number): Promise<number[]> {
    // an in-memory database would lose its data
    if (this.config.DATA_DIR === ":memory:" || idleMs <= 0) return []
    const cutoff = this.clock.now() - idleMs
    const closed: number[] = []
    for (const number of [...this.runtimes.keys()]) {
      if (number === this.defaultTeam || (this.lastUsed.get(number) ?? 0) > cutoff) continue
      const rt = await this.runtimes.get(number)?.catch(() => null)
      if (rt && (rt.s.importer.liveEvents().length > 0 || rt.s.sse.size > 0)) continue
      await this.close(number)
      closed.push(number)
    }
    return closed
  }

  async close(number: number) {
    const r = this.runtimes.get(number)
    if (!r) return
    this.runtimes.delete(number)
    this.lastUsed.delete(number)
    this.sharing.release(number)
    const rt = await r.catch(() => null)
    if (!rt) return
    rt.s.publisher.stop()
    rt.s.sse.closeAll()
    await rt.app.close()
    await rt.s.scheduler.stop()
    rt.s.db.close()
  }

  async closeAll() {
    for (const n of [...this.runtimes.keys()]) await this.close(n)
  }
}
