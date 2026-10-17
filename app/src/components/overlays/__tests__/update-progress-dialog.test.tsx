import { render, screen, within } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { UpdateProgressDialog } from "../update-progress-dialog"

describe("UpdateProgressDialog", () => {
  it("is hidden when nothing is updating", () => {
    render(<UpdateProgressDialog phase={null} />)
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("walks Installing → Restarting with a progress bar", () => {
    const { rerender } = render(
      <UpdateProgressDialog phase="installing" version="2.0.0-alpha.5" />
    )
    const d = screen.getByRole("dialog", { name: "Updating VScout" })
    expect(
      within(d).getByText(/Version 2\.0\.0-alpha\.5\./)
    ).toBeInTheDocument()
    const steps = () =>
      within(screen.getByRole("dialog"))
        .getAllByRole("listitem")
        .map((li) => li.textContent)
    expect(steps()).toEqual([
      "Downloaded, done",
      "Installing, in progress",
      "Restarting",
    ])
    const bar = within(d).getByRole("progressbar", { name: "Update progress" })
    expect(Number(bar.getAttribute("aria-valuenow"))).toBeLessThan(100)

    rerender(
      <UpdateProgressDialog phase="restarting" version="2.0.0-alpha.5" />
    )
    expect(
      within(screen.getByRole("dialog")).getByRole("progressbar")
    ).toHaveAttribute("aria-valuenow", "100")
    expect(steps()).toEqual([
      "Downloaded, done",
      "Installing, done",
      "Restarting, in progress",
    ])
  })
})
