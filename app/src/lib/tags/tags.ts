// Tags (.plan/features/tags.md): labels and groups for people, kept in teamSettings.tags. A tag
// can give permissions; admins have all of them. Shared by the admin and sharing features.
export const TAG_PERMISSIONS = ["manageSharing"] as const
export type TagPermission = (typeof TAG_PERMISSIONS)[number]

export interface Tag {
  id: string
  name: string
  permissions: ReadonlyArray<TagPermission>
}

export const MAX_TAGS = 50
export const TAG_NAME_MAX = 24

/** Labels for the permission switches. */
export const PERMISSION_LABELS: Record<
  TagPermission,
  { title: string; footer: string }
> = {
  manageSharing: {
    title: "Manage Sharing",
    footer: "Can share data with other teams.",
  },
}

/** The person's tags in list order ("Mentor · Pit Crew"); unknown ids are skipped. */
export function tagNames(
  ids: ReadonlyArray<string> | undefined,
  tags: ReadonlyArray<Tag>
): string[] {
  if (!ids?.length) return []
  const mine = new Set(ids)
  return tags.filter((t) => mine.has(t.id)).map((t) => t.name)
}

/** Admins have every permission; others get their tags' permissions. UX only: the server checks. */
export function hasTagPermission(
  user: { role: string; tags?: ReadonlyArray<string> } | null | undefined,
  tags: ReadonlyArray<Tag>,
  permission: TagPermission
): boolean {
  if (!user) return false
  if (user.role === "admin") return true
  if (user.role === "guest") return false
  const mine = new Set(user.tags ?? [])
  return tags.some((t) => mine.has(t.id) && t.permissions.includes(permission))
}

/** The error to show for a tag name, or null when it's fine. */
export function tagNameProblem(
  name: string,
  tags: ReadonlyArray<Tag>,
  ownId?: string
): string | null {
  const n = name.trim()
  if (!n) return "Enter a name."
  if (n.length > TAG_NAME_MAX) return `Use ${TAG_NAME_MAX} characters or fewer.`
  if (
    tags.some((t) => t.id !== ownId && t.name.toLowerCase() === n.toLowerCase())
  )
    return "A tag with this name already exists."
  return null
}
