import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { App } from "konsta/react"
import { describe, expect, it, vi } from "vitest"
import type { Tag } from "@/lib/tags/tags"
import { TagSheet } from "../components/tag-sheet"
import { UserTagsSection } from "../components/user-tags-section"

const pit: Tag = { id: "p", name: "Pit Crew", permissions: [] }
const tags: Tag[] = [
  { id: "m", name: "Mentor", permissions: ["manageSharing"] },
  pit,
]

function sheet(tag: Tag | null, people = 0) {
  const onSave = vi.fn()
  const onDelete = vi.fn()
  render(
    <App theme="ios">
      <TagSheet
        open
        tag={tag}
        tags={tags}
        people={people}
        onSave={onSave}
        onDelete={onDelete}
        onClose={() => {}}
      />
    </App>
  )
  return { onSave, onDelete }
}

describe("Tags (features/tags.md)", () => {
  it("adds a tag with a permission", async () => {
    const { onSave } = sheet(null)
    await userEvent.type(screen.getByLabelText("Name"), "Scout Admin")
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Manage Sharing" })
    )
    await userEvent.click(screen.getByRole("button", { name: "Add Tag" }))
    expect(onSave).toHaveBeenCalledWith({
      name: "Scout Admin",
      permissions: ["manageSharing"],
    })
  })

  it("refuses a name that's taken, ignoring case", async () => {
    const { onSave } = sheet(null)
    await userEvent.type(screen.getByLabelText("Name"), "pit crew")
    expect(
      screen.getByText("A tag with this name already exists.")
    ).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Add Tag" })).toBeDisabled()
    expect(onSave).not.toHaveBeenCalled()
  })

  it("deletes a tag after saying how many people lose it", async () => {
    const { onDelete } = sheet(pit, 4)
    await userEvent.click(screen.getByRole("button", { name: "Delete Tag" }))
    expect(screen.getByText("Delete “Pit Crew”?")).toBeInTheDocument()
    expect(screen.getByText("It’s removed from 4 people.")).toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Delete" }))
    expect(onDelete).toHaveBeenCalled()
  })

  it("checks and unchecks a person's tags; offline it's read-only", async () => {
    const onChange = vi.fn()
    const { rerender } = render(
      <App theme="ios">
        <UserTagsSection tags={tags} value={["m"]} online onChange={onChange} />
      </App>
    )
    expect(screen.getByRole("checkbox", { name: "Mentor" })).toBeChecked()
    await userEvent.click(screen.getByRole("checkbox", { name: "Pit Crew" }))
    expect(onChange).toHaveBeenCalledWith(["m", "p"])
    await userEvent.click(screen.getByRole("checkbox", { name: "Mentor" }))
    expect(onChange).toHaveBeenLastCalledWith([])
    rerender(
      <App theme="ios">
        <UserTagsSection
          tags={tags}
          value={["m"]}
          online={false}
          onChange={onChange}
        />
      </App>
    )
    expect(screen.getByRole("checkbox", { name: "Pit Crew" })).toBeDisabled()
    expect(screen.getByText("Needs connection")).toBeInTheDocument()
  })
})
