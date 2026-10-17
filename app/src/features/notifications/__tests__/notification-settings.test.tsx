import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { App } from "konsta/react"
import { useState } from "react"
import { describe, expect, it } from "vitest"
import { notificationSettings } from "@/lib/contracts/user-settings"
import { NotificationSettings } from "../components/notification-settings"
import type { TeamTiming } from "../components/notification-settings"

type Prefs = ReturnType<typeof notificationSettings.parse>

function Harness({ team }: { team?: TeamTiming | null }) {
  const [prefs, setPrefs] = useState<Prefs>(notificationSettings.parse({}))
  return (
    <App theme="ios" safeAreas={false}>
      <NotificationSettings
        state="subscribed"
        prefs={prefs}
        guest={false}
        onEnable={() => {}}
        onDisable={() => {}}
        onTest={() => {}}
        onChange={(patch) => setPrefs((p) => ({ ...p, ...patch }))}
        teamTiming={team}
      />
      <output data-testid="prefs">{JSON.stringify(prefs)}</output>
    </App>
  )
}

const saved = () => JSON.parse(screen.getByTestId("prefs").textContent) as Prefs
const reminders = () => screen.getByRole("region", { name: "Match reminders" })

describe("Match reminders (owner, 2026-10-17)", () => {
  it("adds up to two more reminders, each adjustable and removable", async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const add = () =>
      user.click(
        within(reminders()).getByRole("button", { name: "Add Reminder" })
      )
    await add()
    expect(saved().extraMatchLeadMinutes).toEqual([5])
    await add()
    expect(saved().extraMatchLeadMinutes).toEqual([5, 2])
    // two extras is the limit
    expect(
      within(reminders()).queryByRole("button", { name: "Add Reminder" })
    ).toBeNull()
    await user.click(
      within(reminders()).getByRole("button", {
        name: "Increase Reminder 2, minutes before",
      })
    )
    expect(saved().extraMatchLeadMinutes).toEqual([6, 2])
    await user.click(
      within(reminders()).getByRole("button", { name: "Remove Reminder 2" })
    )
    expect(saved().extraMatchLeadMinutes).toEqual([2])
    // the first reminder is always there and can't be removed
    expect(
      within(reminders()).queryByRole("button", {
        name: "Remove First reminder",
      })
    ).toBeNull()
  })
})

describe("Match timing", () => {
  const timing = () => screen.getByRole("region", { name: "Match timing" })

  it("says what the adjustment means", async () => {
    const user = userEvent.setup()
    render(<Harness />)
    expect(
      within(timing()).getByText("Matches start when predicted.")
    ).toBeInTheDocument()
    const later = within(timing()).getByRole("button", {
      name: "Increase Match timing adjustment, minutes",
    })
    await user.click(later)
    await user.click(later)
    expect(saved().matchOffsetMinutes).toBe(2)
    expect(
      within(timing()).getByText(
        "Matches start 2 minutes later than predicted."
      )
    ).toBeInTheDocument()
  })

  it("shows the team average and applies it", async () => {
    const user = userEvent.setup()
    render(<Harness team={{ averageOffsetMinutes: 2.6, users: 4 }} />)
    expect(
      within(timing()).getByText("Team average: 2.6 min later (4 people).")
    ).toBeInTheDocument()
    await user.click(
      within(timing()).getByRole("button", {
        name: "Use Team Average (+3 min)",
      })
    )
    expect(saved().matchOffsetMinutes).toBe(3)
    // matching the average: nothing to apply
    expect(
      within(timing()).queryByRole("button", { name: /Use Team Average/ })
    ).toBeNull()
  })

  it("says when no one has adjusted it, and hides the average when unknown", () => {
    const { unmount } = render(
      <Harness team={{ averageOffsetMinutes: null, users: 0 }} />
    )
    expect(
      within(timing()).getByText("No one on the team has adjusted this yet.")
    ).toBeInTheDocument()
    unmount()
    render(<Harness team={null} />)
    expect(within(timing()).queryByText(/Team average|No one/)).toBeNull()
  })
})
