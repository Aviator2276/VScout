// A person's tags (features/tags.md): a checklist on their user page. Online only, like the rest
// of the user page.
import { List } from "@/components/list/list"
import type { Tag } from "@/lib/tags/tags"

export function UserTagsSection({
  tags,
  value,
  online,
  onChange,
}: {
  tags: ReadonlyArray<Tag>
  /** the person's tag ids */
  value: ReadonlyArray<string>
  online: boolean
  onChange: (ids: string[]) => void
}) {
  if (tags.length === 0)
    return (
      <List.Section title="Tags">
        <List.Row title="Add Tags" href="/settings/admin/tags" />
      </List.Section>
    )
  return (
    <List.Section title="Tags" footer={online ? undefined : "Needs connection"}>
      {tags.map((t) => (
        <List.Check
          key={t.id}
          title={t.name}
          checked={value.includes(t.id)}
          disabled={!online}
          onCheckedChange={(on) =>
            onChange(on ? [...value, t.id] : value.filter((id) => id !== t.id))
          }
        />
      ))}
    </List.Section>
  )
}
