import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { App } from "konsta/react"
import { describe, expect, it, vi } from "vitest"
import type { AdminActions } from "@/lib/db/react/data-runtime"
import { BulkAccountsSheet } from "../components/bulk-accounts-sheet"

function mount(createUsers: AdminActions["createUsers"], online = true) {
  render(
    <App theme="ios">
      <BulkAccountsSheet
        open
        online={online}
        onClose={() => {}}
        onCreate={createUsers}
        tagOptions={["Mentor", "Pit Crew"]}
      />
    </App>
  )
}

describe("Add Several Accounts (features/multi-team.md MT-12)", () => {
  it("creates the listed accounts with one password, role and tags", async () => {
    const createUsers = vi.fn<AdminActions["createUsers"]>(async () => ({
      kind: "ok" as const,
      created: [
        { id: "u1", username: "alex" },
        { id: "u2", username: "sam" },
      ],
      skipped: [{ username: "jo", code: "username_taken" }],
    }))
    mount(createUsers)
    const create = screen.getByRole("button", { name: "Create Accounts" })
    expect(create).toBeDisabled()
    await userEvent.type(
      screen.getByLabelText("Accounts"),
      "alex{Enter}sam, Sam Rivera{Enter}jo"
    )
    await userEvent.type(screen.getByLabelText("Common Password"), "short")
    expect(screen.getByText("Use at least 8 characters.")).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText("Common Password"), " enough")
    await userEvent.click(screen.getByRole("checkbox", { name: "Mentor" }))
    expect(screen.getByRole("checkbox", { name: "Mentor" })).toBeChecked()
    await userEvent.click(
      screen.getByRole("button", { name: "Create 3 Accounts" })
    )
    expect(createUsers).toHaveBeenCalledWith({
      role: "scouter",
      password: "short enough",
      tags: ["Mentor"],
      accounts: [
        { username: "alex" },
        { username: "sam", displayName: "Sam Rivera" },
        { username: "jo" },
      ],
    })
    expect(await screen.findByText(/Created 2 accounts/)).toBeInTheDocument()
    expect(screen.getByText("@jo already has an account")).toBeInTheDocument()
  })

  it("blocks bad lines with the line number", async () => {
    mount(vi.fn())
    await userEvent.type(
      screen.getByLabelText("Accounts"),
      "alex{Enter}bad name"
    )
    await userEvent.type(
      screen.getByLabelText("Common Password"),
      "long enough"
    )
    expect(
      screen.getByText(/Line 2: “bad name” isn’t a valid username/)
    ).toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: "Create 1 Account" })
    ).toBeDisabled()
  })

  it("shows the caller's message when it fails", async () => {
    mount(
      vi.fn(async () => ({
        kind: "error" as const,
        message: "Team 1234 is paused.",
      }))
    )
    await userEvent.type(screen.getByLabelText("Accounts"), "alex")
    await userEvent.type(
      screen.getByLabelText("Common Password"),
      "long enough"
    )
    await userEvent.click(
      screen.getByRole("button", { name: "Create 1 Account" })
    )
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Team 1234 is paused."
    )
  })

  it("needs a connection", () => {
    mount(vi.fn(), false)
    expect(screen.getByText("Needs connection")).toBeInTheDocument()
  })
})
