import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { App } from "konsta/react"
import { describe, expect, it, vi } from "vitest"
import type { Share, SharingOverview } from "@/lib/contracts/sharing"
import { ShareSheet } from "../components/share-sheet"
import { SharingSections } from "../components/sharing-sections"
import { kindsLabel } from "../utils/kinds"

const team = (number: number) => ({ number, name: `Team ${number} name` })
const share = (p: Partial<Share>): Share => ({
  id: "s1",
  eventKey: "2026casj",
  fromTeam: team(254),
  toTeam: team(1678),
  kinds: ["scoutEntry"],
  status: "active",
  ...p,
})

describe("Sharing (features/sharing.md)", () => {
  it("names the data simply", () => {
    expect(
      kindsLabel(["scoutEntry", "pitScouting", "postScouting", "comment"])
    ).toBe("All Data")
    expect(kindsLabel(["comment", "scoutEntry"])).toBe(
      "Match Scouting and Comments"
    )
  })

  it("shares all data with a picked team", async () => {
    const onShare = vi.fn()
    render(
      <App theme="ios">
        <ShareSheet
          open
          teams={[team(1678), team(971)]}
          editing={null}
          onShare={onShare}
          onStop={() => {}}
          onClose={() => {}}
        />
      </App>
    )
    const send = screen.getByRole("button", { name: "Share" })
    expect(send).toBeDisabled()
    await userEvent.click(screen.getByRole("checkbox", { name: /Team 971/ }))
    await userEvent.click(send)
    expect(onShare).toHaveBeenCalledWith(971, [
      "scoutEntry",
      "pitScouting",
      "postScouting",
      "comment",
    ])
  })

  it("can pick some data instead, and stop sharing after an alert", async () => {
    const onShare = vi.fn()
    const onStop = vi.fn()
    render(
      <App theme="ios">
        <ShareSheet
          open
          teams={[]}
          editing={{ team: 1678, kinds: ["scoutEntry", "comment"] }}
          onShare={onShare}
          onStop={onStop}
          onClose={() => {}}
        />
      </App>
    )
    await userEvent.click(screen.getByRole("checkbox", { name: "Comments" }))
    await userEvent.click(screen.getByRole("button", { name: "Save" }))
    expect(onShare).toHaveBeenCalledWith(1678, ["scoutEntry"])
    await userEvent.click(screen.getByRole("button", { name: "Stop Sharing" }))
    expect(screen.getByText("Stop sharing with Team 1678?")).toBeInTheDocument()
    expect(
      screen.getByText("They keep what’s already shared.")
    ).toBeInTheDocument()
    await userEvent.click(
      screen
        .getAllByRole("button", { name: "Stop Sharing" })
        .at(-1) as HTMLElement
    )
    expect(onStop).toHaveBeenCalled()
  })

  it("accepts a request and hides a team's data", async () => {
    const onAnswer = vi.fn()
    const onShowTeam = vi.fn()
    const overview: SharingOverview = {
      team: 1678,
      teams: [team(254), team(971)],
      shares: [
        share({ id: "r", status: "offered", kinds: ["scoutEntry", "comment"] }),
        share({ id: "in", fromTeam: team(971) }),
        share({ id: "out", fromTeam: team(1678), toTeam: team(254) }),
      ],
      hiddenTeams: [],
    }
    render(
      <App theme="ios">
        <SharingSections
          overview={overview}
          online
          onAnswer={onAnswer}
          onOpen={() => {}}
          onShowTeam={onShowTeam}
        />
      </App>
    )
    expect(screen.getByText(/wants to share/)).toHaveTextContent(
      "Team 254 wants to share Match Scouting and Comments."
    )
    await userEvent.click(screen.getByRole("button", { name: "Accept" }))
    expect(onAnswer).toHaveBeenCalledWith(
      expect.objectContaining({ id: "r" }),
      true
    )
    expect(screen.getByText("Sharing With")).toBeInTheDocument()
    expect(screen.getAllByText("Team 254")).toHaveLength(2)
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Team 971 · Match Scouting" })
    )
    expect(onShowTeam).toHaveBeenCalledWith(971, false)
  })
})
