import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { App } from "konsta/react"
import type { ReactNode } from "react"
import { describe, expect, it, vi } from "vitest"
import { ApiError, OfflineError } from "@/lib/api/errors"
import type { PlatformTeam } from "../api/platform-api"
import { NewTeamSheet } from "../components/new-team-sheet"
import { TeamSheet } from "../components/team-sheet"
import { platformMessage, statusText } from "../utils/messages"

const DAY = 86_400_000
const wrap = (ui: ReactNode) => render(<App theme="ios">{ui}</App>)
const team = (over: Partial<PlatformTeam> = {}): PlatformTeam => ({
  number: 2276,
  name: "Robo Rams",
  status: "active",
  isDefault: false,
  accounts: 12,
  createdAt: 0,
  deleteAfter: null,
  ...over,
})

describe("server admin copy (MT-7, MT-14)", () => {
  it("describes a team's state", () => {
    expect(statusText(team(), 0)).toBe("Active · 12 accounts")
    expect(statusText(team({ status: "suspended", accounts: 1 }), 0)).toBe(
      "Paused · 1 account"
    )
    expect(statusText(team({ isDefault: true, accounts: null }), 0)).toBe(
      "Active · Default"
    )
    expect(
      statusText(team({ status: "deleting", deleteAfter: 3 * DAY - 1 }), 0)
    ).toBe("Deleting in 3 days")
  })

  it("explains failures", () => {
    const err = (code: string, status = 409) =>
      new ApiError({ status, code }, "http", null)
    expect(platformMessage(err("team_exists"))).toBe(
      "That team is already on this server."
    )
    expect(platformMessage(err("invalid_credentials", 401))).toMatch(
      /don’t match/
    )
    expect(platformMessage(new OfflineError(["http"]))).toMatch(/offline/)
    expect(platformMessage(new Error("x"))).toBe(
      "Something went wrong. Try again."
    )
  })
})

describe("Add Team", () => {
  it("adds a team with its first admin and shows a generated passphrase once", async () => {
    const onCreate = vi.fn(async () => ({
      label: "2276 · Robo Rams",
      admin: { username: "riley", passphrase: "maple-rocket-harbor-12" },
    }))
    wrap(<NewTeamSheet open onClose={() => {}} onCreate={onCreate} />)
    const add = screen.getByRole("button", { name: "Add Team" })
    expect(add).toBeDisabled()
    await userEvent.type(screen.getByLabelText("Team Number"), "22a76")
    expect(screen.getByLabelText("Team Number")).toHaveValue("2276")
    await userEvent.type(screen.getByLabelText("Team Name"), "Robo Rams")
    await userEvent.type(
      screen.getByLabelText("First Admin (Optional)"),
      "Riley"
    )
    await userEvent.click(add)
    expect(onCreate).toHaveBeenCalledWith({
      number: 2276,
      name: "Robo Rams",
      admin: { username: "riley" },
    })
    expect(
      await screen.findByText("maple-rocket-harbor-12")
    ).toBeInTheDocument()
  })

  it("shows the server's reason when it fails", async () => {
    wrap(
      <NewTeamSheet
        open
        onClose={() => {}}
        onCreate={() =>
          Promise.reject(new Error("That team is already on this server."))
        }
      />
    )
    await userEvent.type(screen.getByLabelText("Team Number"), "1")
    await userEvent.click(screen.getByRole("button", { name: "Add Team" }))
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "already on this server"
    )
  })
})

describe("a team's actions", () => {
  const actions = () => ({
    rename: vi.fn(async () => {}),
    setStatus: vi.fn(async () => {}),
    exportData: vi.fn(async () => {}),
    addAccounts: vi.fn(),
    remove: vi.fn(async () => {}),
  })

  it("pauses, exports and deletes after confirming", async () => {
    const a = actions()
    wrap(
      <TeamSheet team={team()} graceDays={30} onClose={() => {}} actions={a} />
    )
    await userEvent.click(screen.getByRole("button", { name: "Pause Team" }))
    expect(a.setStatus).toHaveBeenCalledWith("suspended")
    await userEvent.click(screen.getByRole("button", { name: "Add Accounts…" }))
    expect(a.addAccounts).toHaveBeenCalled()
    await userEvent.click(screen.getByRole("button", { name: "Export Data" }))
    expect(a.exportData).toHaveBeenCalled()
    await userEvent.click(screen.getByRole("button", { name: "Delete Team…" }))
    expect(
      await screen.findByText(/export its data for 30 days/)
    ).toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Delete Team" }))
    expect(a.remove).toHaveBeenCalled()
  })

  it("never offers to pause or delete the default team", () => {
    wrap(
      <TeamSheet
        team={team({ isDefault: true })}
        graceDays={30}
        onClose={() => {}}
        actions={actions()}
      />
    )
    expect(screen.queryByRole("button", { name: "Pause Team" })).toBeNull()
    expect(screen.queryByRole("button", { name: "Delete Team…" })).toBeNull()
    expect(screen.getByText(/default team/)).toBeInTheDocument()
  })

  it("a team being deleted can be resumed", async () => {
    const a = actions()
    wrap(
      <TeamSheet
        team={team({ status: "deleting" })}
        graceDays={30}
        onClose={() => {}}
        actions={a}
      />
    )
    await userEvent.click(screen.getByRole("button", { name: "Resume Team" }))
    expect(a.setStatus).toHaveBeenCalledWith("active")
  })
})
