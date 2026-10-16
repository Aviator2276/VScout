import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { App } from "konsta/react"
import { useState } from "react"
import { beforeAll, describe, expect, it, vi } from "vitest"
import type { WirePitMap } from "@/lib/contracts/pit-map"
import { PitMapCanvas } from "../components/pit-map-canvas"
import { PitMapExplorer } from "../components/pit-map-explorer"
import { pitModel } from "../utils/pit-map-model"
import type { PitFilter } from "../utils/pit-map-model"

beforeAll(() => {
  // jsdom has no ResizeObserver: the viewport stays unmeasured (the drawing fits its box)
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    }
  )
  // Reduce Motion: zoom changes land at once instead of animating (deterministic under load)
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("prefers-reduced-motion"),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }))
})

const map: WirePitMap = {
  rev: 1,
  imageUrl: "https://api.test/pit-map.svg",
  width: 400,
  height: 200,
  pits: [],
  layout: {
    slots: [
      { address: "A1", x: 0, y: 0, w: 50, h: 50, teamNumber: 254 },
      { address: "A2", x: 50, y: 0, w: 50, h: 50, teamNumber: 1678 },
      { address: "A3", x: 100, y: 0, w: 50, h: 50, teamNumber: 2276 },
      { address: "B1", x: 0, y: 100, w: 50, h: 50, teamNumber: null },
    ],
    areas: [{ x: 200, y: 0, w: 100, h: 60, label: "Inspection" }],
    labels: [{ x: 200, y: 100, w: 100, h: 60, text: "Field" }],
    walls: [],
    arrows: [],
  },
}
const progress = {
  scouted: new Set([254, 1678]),
  photographed: new Set([254]),
}
const names = new Map([
  [254, "The Cheesy Poofs"],
  [1678, "Citrus Circuits"],
  [2276, "Our Team"],
])

function Harness(props: {
  onOpenTeam?: (n: number) => void
  onPitScout?: (n: number) => void
  focusTeam?: number
}) {
  const [filter, setFilter] = useState<PitFilter>("all")
  return (
    <App theme="ios" safeAreas={false}>
      <PitMapExplorer
        map={map}
        progress={progress}
        names={names}
        ourTeam={2276}
        filter={filter}
        onFilterChange={setFilter}
        focusTeam={props.focusTeam ?? null}
        onOpenTeam={props.onOpenTeam ?? (() => {})}
        onPitScout={props.onPitScout}
      />
    </App>
  )
}

const pit = (name: RegExp) => screen.getByRole("button", { name })

describe("Pit map explorer (features/pit-map.md)", () => {
  it("draws every team pit as a button labeled with its status (criterion 4)", () => {
    render(<Harness />)
    expect(
      pit(/^Pit A1, team 254, The Cheesy Poofs, pit-scouted, photo taken$/)
    ).toBeInTheDocument()
    expect(
      pit(/^Pit A2, team 1678, .*pit-scouted, no photo$/)
    ).toBeInTheDocument()
    expect(
      pit(/^Pit A3, team 2276, .*not pit-scouted, no photo$/)
    ).toBeInTheDocument()
    // the empty pit is drawn but isn't a control
    expect(screen.queryByRole("button", { name: /B1/ })).toBeNull()
    expect(screen.getByText("Inspection")).toBeInTheDocument()
    const legend = screen.getByRole("list", { name: "Legend" })
    expect(within(legend).getByText("Done").parentElement).toHaveTextContent(
      "1"
    )
    expect(
      within(legend).getByText("Partly done").parentElement
    ).toHaveTextContent("1")
    expect(within(legend).getByText("To do").parentElement).toHaveTextContent(
      "1"
    )
  })

  it("search selects the best match and tapping a pit selects it (criterion 5)", async () => {
    const user = userEvent.setup()
    const onOpenTeam = vi.fn()
    const onPitScout = vi.fn()
    render(<Harness onOpenTeam={onOpenTeam} onPitScout={onPitScout} />)
    await user.type(
      screen.getByRole("searchbox", { name: "Search pits" }),
      "citrus"
    )
    expect(
      screen.getByText("Pit A2 · 1678 Citrus Circuits")
    ).toBeInTheDocument()
    expect(pit(/team 1678/)).toHaveAttribute("aria-pressed", "true")
    let card = screen.getByRole("region", { name: "Pit A2 selected" })
    expect(within(card).getByText("Pit-scouted")).toBeInTheDocument()
    expect(within(card).getByText("No robot photo yet")).toBeInTheDocument()
    expect(within(card).getByText("Pit A2 · Partly done")).toBeInTheDocument()

    await user.click(pit(/team 2276/))
    card = screen.getByRole("region", { name: "Pit A3 selected" })
    expect(within(card).getByText("Our pit")).toBeInTheDocument()
    await user.click(within(card).getByRole("button", { name: "Open Team" }))
    expect(onOpenTeam).toHaveBeenCalledWith(2276)
    await user.click(within(card).getByRole("button", { name: "Pit Scout" }))
    expect(onPitScout).toHaveBeenCalledWith(2276)

    await user.clear(screen.getByRole("searchbox", { name: "Search pits" }))
    await user.type(
      screen.getByRole("searchbox", { name: "Search pits" }),
      "9999"
    )
    expect(screen.getByText("No pit for “9999”")).toBeInTheDocument()
  })

  it("selects the deep-linked team and hides Pit Scout without permission", () => {
    render(<Harness focusTeam={254} />)
    const card = screen.getByRole("region", { name: "Pit A1 selected" })
    expect(within(card).getByText("Pit-scouted")).toBeInTheDocument()
    expect(within(card).queryByRole("button", { name: /Pit Scout/ })).toBeNull()
  })

  it("the To Do filter dims done pits only (criterion 6)", async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole("radio", { name: "To Do" }))
    expect(pit(/team 254,/)).toHaveClass("opacity-25")
    expect(pit(/team 1678/)).not.toHaveClass("opacity-25")
    expect(pit(/team 2276/)).not.toHaveClass("opacity-25")
  })

  it("the zoom buttons change the announced zoom (criterion 7)", async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const zoom = screen.getByRole("status", { name: "Zoom" })
    expect(zoom).toHaveTextContent("100%")
    await user.click(screen.getByRole("button", { name: "Zoom In" }))
    await waitFor(() => expect(zoom).toHaveTextContent("150%"))
    await user.click(screen.getByRole("button", { name: "Zoom Out" }))
    await waitFor(() => expect(zoom).toHaveTextContent("100%"))
    await user.click(screen.getByRole("button", { name: "Zoom Out" }))
    await waitFor(() => expect(zoom).toHaveTextContent("67%"))
    // the map layer fills its box by position, not a percentage height (Safari cut it off)
    expect(screen.getByRole("application")).toHaveClass("absolute", "inset-0")
    // the controls sit outside the map, so they never cover a pit
    expect(
      screen
        .getByRole("application")
        .contains(screen.getByRole("toolbar", { name: "Map zoom" }))
    ).toBe(false)
  })
})

describe('Team page pit map (features/pit-map.md "Team page")', () => {
  it("outlines one team's pit and dims the rest", () => {
    const { container } = render(
      <PitMapCanvas
        model={pitModel(map)}
        progress={progress}
        names={names}
        ourTeam={null}
        spotlight={1678}
      />
    )
    expect(
      screen.getByRole("img", {
        name: "Pit map with team 1678’s pit highlighted",
      })
    ).toBeInTheDocument()
    const pits = [...container.querySelectorAll("g.transition-opacity")]
    const dim = pits.filter((g) => g.classList.contains("opacity-25"))
    expect(pits).toHaveLength(4)
    expect(dim).toHaveLength(3)
    expect(pits.find((g) => !dim.includes(g))?.textContent).toContain("1678")
  })
})
