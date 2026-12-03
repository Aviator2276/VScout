// Tags (.plan/features/tags.md): labels and groups for people, kept in teamSettings.tags. A tag can
// give permissions from a fixed list; admins have all of them.
import { z } from "zod"
import { problem, zodErrors } from "../lib/problem.js"

export const TAG_PERMISSIONS = ["manageSharing"] as const
export type TagPermission = (typeof TAG_PERMISSIONS)[number]

export const MAX_TAGS = 50
export const TAG_NAME_MAX = 24

export interface Tag {
  id: string
  name: string
  permissions: TagPermission[]
}

const tagSchema = z.object({
  id: z.string().min(1).max(40),
  name: z.string().trim().min(1).max(TAG_NAME_MAX),
  permissions: z.array(z.enum(TAG_PERMISSIONS)).max(TAG_PERMISSIONS.length).default([]),
})

/** A new team's tags (TG-5): Mentor, which can manage sharing. */
export function defaultTags(id: string): Tag[] {
  return [{ id, name: "Mentor", permissions: ["manageSharing"] }]
}

/** Validates a tag list from a client. Names are unique ignoring case. */
export function parseTags(raw: unknown, path = "record.tags"): Tag[] {
  const r = z.array(tagSchema).max(MAX_TAGS).safeParse(raw)
  if (!r.success) throw problem(422, "validation_failed", { errors: zodErrors(r.error.issues, path) })
  const names = new Set<string>()
  const ids = new Set<string>()
  for (const [i, t] of r.data.entries()) {
    const key = t.name.toLowerCase()
    if (names.has(key))
      throw problem(422, "validation_failed", {
        errors: [{ path: `${path}.${i}.name`, code: "tag_name_taken", message: "A tag with this name already exists." }],
      })
    if (ids.has(t.id)) throw problem(422, "validation_failed", { errors: [{ path: `${path}.${i}.id`, code: "duplicate" }] })
    names.add(key)
    ids.add(t.id)
    t.permissions = [...new Set(t.permissions)]
  }
  return r.data
}

/** The stored list; anything malformed is dropped rather than failing a read. */
export function readTags(raw: unknown): Tag[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((t) => {
    const r = tagSchema.safeParse(t)
    return r.success ? [r.data] : []
  })
}

/** Turns "Mentor, pit crew" style input (any case) into tag names, trimmed and de-duplicated. */
export function cleanTagNames(names: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const n of names) {
    const name = n.trim().slice(0, TAG_NAME_MAX)
    if (!name || seen.has(name.toLowerCase())) continue
    seen.add(name.toLowerCase())
    out.push(name)
  }
  return out
}
