import { createFileRoute } from "@tanstack/react-router"
import { z } from "zod"
import { DataView } from "@/components/data-view/data-view"
import { Plus, TagIcon } from "@/components/icons/icon"
import { NavBackButton } from "@/components/layout/nav-back-button"
import { StackPage } from "@/components/layout/stack-page"
import { List } from "@/components/list/list"
import { useToast } from "@/components/overlays/toaster"
import { useTags, useUsers } from "@/features/admin/api/get-admin"
import { TagSheet } from "@/features/admin/components/tag-sheet"
import { useOnline } from "@/hooks/use-online"
import { useAdminActions, useWriter } from "@/lib/db/react/data-runtime"
import type { DataState } from "@/lib/db/react/data-state"
import { MAX_TAGS, PERMISSION_LABELS } from "@/lib/tags/tags"
import type { Tag } from "@/lib/tags/tags"

export const Route = createFileRoute(
  "/_authed/_event/_tabs/settings/admin/tags"
)({
  validateSearch: z.object({
    /** a tag id, or "new" */
    tag: z.string().max(40).optional().catch(undefined),
  }),
  component: Tags,
})

// features/tags.md: labels and groups for people; a tag can give permissions.
function Tags() {
  const tags = useTags()
  const users = useUsers(useOnline())
  const admin = useAdminActions()
  const { ids } = useWriter()
  const toast = useToast()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const open = (tag: string | undefined) =>
    void navigate({ search: { tag }, replace: tag === undefined })
  const people = (id: string) =>
    users.status === "success"
      ? users.data.filter((u) => u.active && u.tags?.includes(id)).length
      : 0
  const state: DataState<ReadonlyArray<Tag>> =
    tags === undefined
      ? { status: "loading" }
      : tags.length === 0
        ? { status: "empty" }
        : { status: "success", data: tags }
  const editing =
    search.tag && search.tag !== "new"
      ? (tags?.find((t) => t.id === search.tag) ?? null)
      : null
  const save = (next: ReadonlyArray<Tag>, done: string) =>
    void admin.saveTags(next).then(
      () => {
        open(undefined)
        toast.show({ title: done })
      },
      () => toast.show({ title: "Couldn’t save. Try again." })
    )
  return (
    <StackPage
      title="Tags"
      leading={<NavBackButton parentHref="/settings/admin" label="Admin" />}
      trailing={
        <button
          type="button"
          aria-label="Add Tag"
          disabled={tags === undefined || tags.length >= MAX_TAGS}
          onClick={() => open("new")}
          className="inline-flex size-11 items-center justify-center rounded-full text-primary disabled:opacity-40"
        >
          <Plus aria-hidden size={24} />
        </button>
      }
    >
      <DataView state={state} size="page">
        <DataView.Empty
          icon={TagIcon}
          title="No Tags"
          description="Use tags to label and group people."
        />
        <DataView.Success>
          {(list: ReadonlyArray<Tag>) => (
            <List.Section footer="Use tags to label and group people.">
              {list.map((t) => (
                <List.Row
                  key={t.id}
                  title={t.name}
                  subtitle={
                    t.permissions.length
                      ? t.permissions
                          .map((p) => PERMISSION_LABELS[p].title)
                          .join(", ")
                      : undefined
                  }
                  detail={peopleLabel(people(t.id))}
                  onSelect={() => open(t.id)}
                />
              ))}
            </List.Section>
          )}
        </DataView.Success>
      </DataView>
      <TagSheet
        open={search.tag === "new" || editing !== null}
        tag={editing}
        tags={tags ?? []}
        people={editing ? people(editing.id) : 0}
        onClose={() => open(undefined)}
        onSave={(t) =>
          editing
            ? save(
                (tags ?? []).map((x) =>
                  x.id === editing.id ? { ...x, ...t } : x
                ),
                "Tag saved"
              )
            : save([...(tags ?? []), { id: ids.newId(), ...t }], "Tag added")
        }
        onDelete={() =>
          editing &&
          save(
            (tags ?? []).filter((x) => x.id !== editing.id),
            "Tag deleted"
          )
        }
      />
    </StackPage>
  )
}

/** "1 Person", "4 People"; nothing when no one has the tag */
function peopleLabel(n: number): string | undefined {
  if (n === 0) return undefined
  return n === 1 ? "1 Person" : `${n} People`
}
