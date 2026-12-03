// Accounts (REQUIREMENTS §3.1, §3.3). Credentials live in `users`; the directory entry each client
// syncs is the `user` record in the change log (guests never appear in it).
import type { Db } from "../db/db.js"
import { iso } from "../lib/clock.js"
import { uuidv7 } from "../lib/ids.js"
import { generatePassphrase, hashPassword } from "../lib/passwords.js"
import { problem } from "../lib/problem.js"
import type { Rec } from "./entities.js"
import { TAG_PERMISSIONS, cleanTagNames, defaultTags, readTags } from "./tags.js"
import type { Tag, TagPermission } from "./tags.js"
import type { Store } from "./store.js"

export interface UserRow {
  id: string
  username: string
  display_name: string
  role: "admin" | "scouter"
  active: number
  password_hash: string
  tokens_valid_after: number
  created_at: number
  updated_at: number
  /** replaced by tags (features/tags.md TG-5); cleared on upgrade */
  title: string | null
  /** JSON array of tag ids (teamSettings.tags) */
  tags: string
}

const tagIds = (u: Pick<UserRow, "tags">): string[] => {
  try {
    const v: unknown = JSON.parse(u.tags)
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []
  } catch {
    return []
  }
}

export class Users {
  constructor(
    private db: Db,
    private store: Store
  ) {}

  byId(id: string): UserRow | undefined {
    return this.db.get<UserRow>("SELECT * FROM users WHERE id = ?", id)
  }

  byUsername(username: string): UserRow | undefined {
    return this.db.get<UserRow>("SELECT * FROM users WHERE username = ?", username.trim())
  }

  all(): UserRow[] {
    return this.db.all<UserRow>("SELECT * FROM users ORDER BY display_name COLLATE NOCASE")
  }

  count(): number {
    return this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM users")?.n ?? 0
  }

  activeAdmins(): number {
    return this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1")?.n ?? 0
  }

  /** The directory record clients sync. */
  record(id: string): Rec | undefined {
    return this.store.live("user", id)
  }

  private publish(u: UserRow, actorId?: string, opId?: string): Rec {
    const prev = this.store.get("user", u.id)
    const rec: Rec = {
      id: u.id,
      rev: (prev?.rev ?? 0) + 1,
      updatedAt: iso(this.store.now()),
      username: u.username,
      displayName: u.display_name,
      role: u.role,
      active: u.active === 1,
      tags: tagIds(u),
    }
    this.store.put("user", rec, { actorId, opId, source: actorId ? "client" : "system" })
    return rec
  }

  async create(
    input: {
      username: string
      displayName: string
      role: "admin" | "scouter"
      password?: string
      /** tag ids */
      tags?: string[]
      /** a hash computed once for a batch sharing one password (createMany) */
      passwordHash?: string
    },
    actorId?: string,
    opId?: string
  ): Promise<{ user: Rec; passphrase: string }> {
    const username = input.username.trim()
    if (!/^[A-Za-z0-9._-]{2,40}$/.test(username))
      throw problem(422, "validation_failed", {
        errors: [{ path: "username", code: "invalid_format", message: "2–40 letters, digits, . _ -" }],
      })
    if (this.byUsername(username)) throw problem(409, "username_taken", { current: null })
    const passphrase = input.password ?? generatePassphrase()
    const hash = input.passwordHash ?? (await hashPassword(passphrase))
    const now = this.store.now()
    const row: UserRow = {
      id: uuidv7(now),
      username,
      display_name: input.displayName.trim() || username,
      role: input.role,
      active: 1,
      password_hash: hash,
      tokens_valid_after: 0,
      created_at: now,
      updated_at: now,
      title: null,
      tags: JSON.stringify(this.checkTagIds(input.tags ?? [])),
    }
    const user = this.store.tx(() => {
      if (this.byUsername(username)) throw problem(409, "username_taken", { current: null })
      this.db.run(
        `INSERT INTO users (id, username, display_name, role, active, password_hash, tokens_valid_after, created_at, updated_at, tags)
         VALUES (?, ?, ?, ?, 1, ?, 0, ?, ?, ?)`,
        row.id,
        row.username,
        row.display_name,
        row.role,
        row.password_hash,
        now,
        now,
        row.tags
      )
      return this.publish(row, actorId, opId)
    })
    return { user, passphrase }
  }

  /**
   * Many accounts with one common password (features/multi-team.md MT-12). The password is hashed
   * once; a username that's taken or invalid is skipped, never failing the rest.
   */
  async createMany(
    accounts: Array<{ username: string; displayName?: string }>,
    /** tagNames: names, created when missing (features/tags.md TG-7) */
    opts: { role: "admin" | "scouter"; password: string; tagNames?: string[] },
    actorId?: string,
    opId?: string
  ): Promise<{ created: Rec[]; skipped: Array<{ username: string; code: string }> }> {
    const passwordHash = await hashPassword(opts.password)
    const tags = this.resolveTagNames(opts.tagNames ?? [], actorId)
    const created: Rec[] = []
    const skipped: Array<{ username: string; code: string }> = []
    const seen = new Set<string>()
    for (const [i, a] of accounts.entries()) {
      const username = a.username.trim()
      if (seen.has(username.toLowerCase())) {
        skipped.push({ username, code: "duplicate_in_list" })
        continue
      }
      seen.add(username.toLowerCase())
      try {
        const r = await this.create(
          { username, displayName: a.displayName ?? "", role: opts.role, password: opts.password, passwordHash, tags },
          actorId,
          opId ? `${opId}:${i}` : undefined
        )
        created.push(r.user)
      } catch (e) {
        const code = (e as { code?: string }).code
        if (code === "username_taken" || code === "validation_failed") skipped.push({ username, code: code === "validation_failed" ? "invalid_username" : code })
        else throw e
      }
    }
    return { created, skipped }
  }

  /** Role / active changes. Never demotes or deactivates the last active admin (409 last_admin). */
  update(
    id: string,
    patch: { role?: "admin" | "scouter"; active?: boolean; displayName?: string; tags?: string[] },
    actorId?: string,
    opId?: string
  ): { user: Rec; roleChanged: boolean; deactivated: boolean } {
    return this.store.tx(() => {
      const u = this.byId(id)
      if (!u) throw problem(404, "not_found", { current: null })
      const role = patch.role ?? u.role
      const active = patch.active ?? u.active === 1
      const losesAdmin = u.role === "admin" && u.active === 1 && (role !== "admin" || !active)
      if (losesAdmin && this.activeAdmins() <= 1)
        throw problem(409, "last_admin", { detail: "Keep at least one active admin", current: this.record(id) ?? null })
      const now = this.store.now()
      const next: UserRow = {
        ...u,
        role,
        active: active ? 1 : 0,
        display_name: patch.displayName?.trim() || u.display_name,
        tags: patch.tags === undefined ? u.tags : JSON.stringify(this.checkTagIds(patch.tags)),
        updated_at: now,
      }
      const roleChanged = role !== u.role
      const deactivated = u.active === 1 && !active
      if (roleChanged || deactivated) next.tokens_valid_after = now
      this.db.run(
        "UPDATE users SET role = ?, active = ?, display_name = ?, tags = ?, updated_at = ?, tokens_valid_after = ? WHERE id = ?",
        next.role,
        next.active,
        next.display_name,
        next.tags,
        now,
        next.tokens_valid_after,
        id
      )
      const changed = roleChanged || deactivated || next.active !== u.active || next.display_name !== u.display_name || next.tags !== u.tags
      const user = changed ? this.publish(next, actorId, opId) : (this.record(id) ?? this.publish(next, actorId, opId))
      return { user, roleChanged, deactivated }
    })
  }

  // ---- tags (features/tags.md) ---------------------------------------------------------------

  tags(): Tag[] {
    return readTags(this.store.live("teamSettings", "team")?.tags)
  }

  /** Admins have every permission; others get the union of their tags' permissions. */
  permissions(id: string): Set<TagPermission> {
    const u = this.byId(id)
    if (!u || u.active !== 1) return new Set()
    if (u.role === "admin") return new Set(TAG_PERMISSIONS)
    const mine = new Set(tagIds(u))
    return new Set(this.tags().flatMap((t) => (mine.has(t.id) ? t.permissions : [])))
  }

  can(id: string, permission: TagPermission): boolean {
    return this.permissions(id).has(permission)
  }

  /** Everyone with this tag (a tag is a group, TG-4). */
  withTag(tagId: string): UserRow[] {
    return this.all().filter((u) => tagIds(u).includes(tagId))
  }

  private checkTagIds(ids: readonly string[]): string[] {
    const known = new Set(this.tags().map((t) => t.id))
    const out = [...new Set(ids)]
    const unknown = out.find((t) => !known.has(t))
    if (unknown !== undefined)
      throw problem(422, "validation_failed", { errors: [{ path: "tags", code: "unknown_tag", message: "That tag doesn’t exist." }] })
    return out
  }

  /** Tag ids for names, any case; missing names become new tags with no permissions (TG-7). */
  resolveTagNames(names: readonly string[], actorId?: string): string[] {
    const wanted = cleanTagNames(names)
    if (!wanted.length) return []
    return this.store.tx(() => {
      const tags = this.tags()
      const ids: string[] = []
      let added = false
      for (const name of wanted) {
        const hit = tags.find((t) => t.name.toLowerCase() === name.toLowerCase())
        if (hit) ids.push(hit.id)
        else {
          const t: Tag = { id: uuidv7(this.store.now()), name, permissions: [] }
          tags.push(t)
          ids.push(t.id)
          added = true
        }
      }
      if (added) this.writeTags(tags, actorId)
      return ids
    })
  }

  private writeTags(tags: Tag[], actorId?: string) {
    const current = this.store.live("teamSettings", "team")
    const next: Rec = { ...(current ?? { id: "team", teamNumber: null }), id: "team", tags, rev: (current?.rev ?? 0) + 1, updatedAt: iso(this.store.now()) }
    this.store.put("teamSettings", next, { actorId, source: actorId ? "client" : "system" })
  }

  /** Removes deleted tags from everyone (TG-6). */
  pruneTags(actorId?: string): void {
    const known = new Set(this.tags().map((t) => t.id))
    this.store.tx(() => {
      for (const u of this.all()) {
        const ids = tagIds(u)
        const kept = ids.filter((t) => known.has(t))
        if (kept.length === ids.length) continue
        const next = { ...u, tags: JSON.stringify(kept), updated_at: this.store.now() }
        this.db.run("UPDATE users SET tags = ?, updated_at = ? WHERE id = ?", next.tags, next.updated_at, u.id)
        this.publish(next, actorId)
      }
    })
  }

  /**
   * One-time upgrade from titles (TG-5): a Mentor tag with Manage Sharing, and each title becomes a
   * tag on its user. Runs once: afterwards teamSettings.tags exists.
   */
  migrateTitles(): void {
    const settings = this.store.live("teamSettings", "team")
    if (!settings || Array.isArray(settings.tags)) return
    this.store.tx(() => {
      const tags: Tag[] = defaultTags(uuidv7(this.store.now()))
      const byName = (name: string) => tags.find((t) => t.name.toLowerCase() === name.toLowerCase())
      const titled = this.all().filter((u) => u.title?.trim())
      for (const u of titled) {
        const [name] = cleanTagNames([u.title ?? ""])
        if (!name) continue
        let t = byName(name)
        if (!t) {
          t = { id: uuidv7(this.store.now()), name, permissions: [] }
          tags.push(t)
        }
        const next = { ...u, title: null, tags: JSON.stringify([...new Set([...tagIds(u), t.id])]), updated_at: this.store.now() }
        this.db.run("UPDATE users SET title = NULL, tags = ?, updated_at = ? WHERE id = ?", next.tags, next.updated_at, u.id)
        this.publish(next)
      }
      this.writeTags(tags.slice(0, 50))
    })
  }

  async setPassword(id: string, password: string): Promise<void> {
    const hash = await hashPassword(password)
    this.db.run("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?", hash, this.store.now(), id)
  }

  /** Access tokens issued before now stop working (role change, revoke, deactivate). */
  invalidateTokens(id: string) {
    this.db.run("UPDATE users SET tokens_valid_after = ? WHERE id = ?", this.store.now(), id)
  }
}
