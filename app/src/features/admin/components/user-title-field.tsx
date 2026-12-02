// A user's title, such as "Mentor" (features/multi-team.md MT-12): a label only, not a role.
// Saved when the field loses focus; online only, like the rest of the user page.
import { useState } from "react"
import { TextField } from "@/components/form/text-field"
import { useAdminActions } from "@/lib/db/react/data-runtime"
import type { OnlineResult } from "@/lib/sync/live-actions"

export function UserTitleField({
  userId,
  title,
  online,
  onSaved,
}: {
  userId: string
  title: string | null
  online: boolean
  onSaved: (r: OnlineResult) => void
}) {
  const admin = useAdminActions()
  const [value, setValue] = useState(title ?? "")
  const save = () => {
    const next = value.trim() || null
    if (next === (title ?? null)) return
    void admin.patchUser(userId, { title: next }).then((r) => {
      if (r.kind !== "ok") setValue(title ?? "")
      onSaved(r)
    })
  }
  return (
    <TextField
      label="Title"
      value={value}
      onValueChange={setValue}
      onBlur={save}
      placeholder="None"
      maxLength={40}
      disabled={!online}
      enterKeyHint="done"
      description="A label such as Mentor. It doesn’t change what this person can do."
    />
  )
}
