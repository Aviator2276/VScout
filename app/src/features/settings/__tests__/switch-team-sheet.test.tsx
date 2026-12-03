import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { App } from "konsta/react"
import { describe, expect, it, vi } from "vitest"
import { SwitchTeamSheet } from "../components/switch-team-sheet"

const teams = [
  { number: 0, name: "Home" },
  { number: 2276, name: "Robo Rams" },
  { number: 1234, name: "Team 1234" },
]

function mount() {
  const onPick = vi.fn()
  const onClose = vi.fn()
  render(
    <App theme="ios">
      <SwitchTeamSheet
        open
        teams={teams}
        current={2276}
        onPick={onPick}
        onClose={onClose}
      />
    </App>
  )
  return { onPick, onClose }
}

describe("Switch Team (features/multi-team.md MT-15)", () => {
  it("lists the teams and marks the current one", () => {
    mount()
    expect(screen.getByText("0 · Home")).toBeInTheDocument()
    expect(screen.getByText("Team 1234")).toBeInTheDocument()
    expect(screen.getByLabelText("Current team")).toBeInTheDocument()
    expect(
      screen.getByText(/keeps its own data and sign-in/)
    ).toBeInTheDocument()
  })

  it("picks another team; the current one just closes", async () => {
    const { onPick, onClose } = mount()
    await userEvent.click(screen.getByText("0 · Home"))
    expect(onPick).toHaveBeenCalledWith(0)
    await userEvent.click(screen.getByText("2276 · Robo Rams"))
    expect(onClose).toHaveBeenCalled()
    expect(onPick).toHaveBeenCalledTimes(1)
  })
})
