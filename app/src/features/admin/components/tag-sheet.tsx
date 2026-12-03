// Settings → Admin → Tags → a tag (features/tags.md): name, permissions, delete. Saving goes
// through the outbox, so it works offline.
import { useState } from "react"
import { Button } from "@/components/controls/button"
import { TextField } from "@/components/form/text-field"
import { List } from "@/components/list/list"
import { ConfirmAlert } from "@/components/overlays/confirm-alert"
import { Sheet } from "@/components/overlays/sheet"
import {
  PERMISSION_LABELS,
  TAG_NAME_MAX,
  TAG_PERMISSIONS,
  tagNameProblem,
} from "@/lib/tags/tags"
import type { Tag, TagPermission } from "@/lib/tags/tags"

export function TagSheet({
  open,
  tag,
  tags,
  people,
  onSave,
  onDelete,
  onClose,
}: {
  open: boolean
  /** null: a new tag */
  tag: Tag | null
  tags: ReadonlyArray<Tag>
  /** how many people have this tag */
  people: number
  onSave: (tag: { name: string; permissions: TagPermission[] }) => void
  onDelete: () => void
  onClose: () => void
}) {
  return (
    <Sheet open={open} onOpenChange={(o) => (o ? undefined : onClose())}>
      <Sheet.Content title={tag ? tag.name : "New Tag"} detent="large">
        {open ? (
          <TagForm
            key={tag?.id ?? "new"}
            tag={tag}
            tags={tags}
            people={people}
            onSave={onSave}
            onDelete={onDelete}
          />
        ) : null}
      </Sheet.Content>
    </Sheet>
  )
}

function TagForm({
  tag,
  tags,
  people,
  onSave,
  onDelete,
}: {
  tag: Tag | null
  tags: ReadonlyArray<Tag>
  people: number
  onSave: (tag: { name: string; permissions: TagPermission[] }) => void
  onDelete: () => void
}) {
  const [name, setName] = useState(tag?.name ?? "")
  const [permissions, setPermissions] = useState<ReadonlyArray<TagPermission>>(
    tag?.permissions ?? []
  )
  const [touched, setTouched] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const problem = tagNameProblem(name, tags, tag?.id)
  const changed =
    !tag ||
    name.trim() !== tag.name ||
    permissions.length !== tag.permissions.length ||
    permissions.some((p) => !tag.permissions.includes(p))
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        setTouched(true)
        if (problem || !changed) return
        onSave({ name: name.trim(), permissions: [...permissions] })
      }}
    >
      <TextField
        label="Name"
        value={name}
        onValueChange={(v) => {
          setName(v)
          setTouched(true)
        }}
        placeholder="Pit Crew"
        maxLength={TAG_NAME_MAX}
        autoComplete="off"
        {...(touched && problem ? { errors: [problem] } : {})}
      />
      {TAG_PERMISSIONS.map((p) => (
        <List.Section key={p} footer={PERMISSION_LABELS[p].footer}>
          <List.Toggle
            title={PERMISSION_LABELS[p].title}
            checked={permissions.includes(p)}
            onCheckedChange={(on) =>
              setPermissions((ps) =>
                on ? [...ps, p] : ps.filter((x) => !Object.is(x, p))
              )
            }
          />
        </List.Section>
      ))}
      <Button
        type="submit"
        size="large"
        className="mt-4"
        disabled={!changed || (touched && problem !== null)}
      >
        {tag ? "Save" : "Add Tag"}
      </Button>
      {tag ? (
        <Button variant="destructive" onClick={() => setConfirm(true)}>
          Delete Tag
        </Button>
      ) : null}
      {tag ? (
        <ConfirmAlert
          open={confirm}
          onOpenChange={setConfirm}
          title={`Delete “${tag.name}”?`}
          description={
            people === 0
              ? "No one has this tag."
              : `It’s removed from ${people === 1 ? "1 person" : `${people} people`}.`
          }
          confirmLabel="Delete"
          tone="destructive"
          onConfirm={onDelete}
        />
      ) : null}
    </form>
  )
}
