import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useState } from "react"
import { describe, expect, it, vi } from "vitest"
import { PhotoViewer } from "../photo-viewer"
import type { ViewerPhoto } from "../photo-viewer"

const photos: ViewerPhoto[] = [1, 2, 3].map((n) => ({
  id: `p${n}`,
  url: `https://media.test/p${n}.jpg`,
  thumbUrl: `https://media.test/p${n}_thumb.jpg`,
  alt: "Team 254’s robot",
}))

function Harness({
  start,
  list = photos,
  spy,
}: {
  start: number | null
  list?: ViewerPhoto[]
  spy?: (i: number | null) => void
}) {
  const [index, setIndex] = useState<number | null>(start)
  return (
    <>
      <button type="button" onClick={() => setIndex(0)}>
        Open
      </button>
      <PhotoViewer
        title="Team 254 robot photos"
        photos={list}
        index={index}
        onIndexChange={(i) => {
          spy?.(i)
          setIndex(i)
        }}
      />
    </>
  )
}

const dialog = () =>
  screen.getByRole("dialog", { name: "Team 254 robot photos" })

describe("PhotoViewer", () => {
  it("is closed without an index and opens at the given photo", async () => {
    const user = userEvent.setup()
    render(<Harness start={null} />)
    expect(screen.queryByRole("dialog")).toBeNull()
    await user.click(screen.getByRole("button", { name: "Open" }))
    expect(dialog()).toBeInTheDocument()
    expect(within(dialog()).getByText("1 of 3")).toBeInTheDocument()
    expect(
      within(dialog()).getByRole("img", { name: "Team 254’s robot, 1 of 3" })
    ).toHaveAttribute("src", "https://media.test/p1.jpg")
  })

  it("steps with the arrows, the keyboard and the thumbnails", async () => {
    const user = userEvent.setup()
    const spy = vi.fn()
    render(<Harness start={1} spy={spy} />)
    const d = dialog()
    expect(within(d).getByText("2 of 3")).toBeInTheDocument()
    await user.click(within(d).getByRole("button", { name: "Next Photo" }))
    expect(spy).toHaveBeenLastCalledWith(2)
    expect(within(d).getByText("3 of 3")).toBeInTheDocument()
    expect(within(d).getByRole("button", { name: "Next Photo" })).toBeDisabled()
    await user.keyboard("{ArrowLeft}")
    expect(spy).toHaveBeenLastCalledWith(1)
    await user.click(within(d).getByRole("button", { name: "Photo 1" }))
    expect(spy).toHaveBeenLastCalledWith(0)
    expect(within(d).getByRole("button", { name: "Photo 1" })).toHaveAttribute(
      "aria-current",
      "true"
    )
    expect(
      within(d).getByRole("button", { name: "Previous Photo" })
    ).toBeDisabled()
  })

  it("zooms with the zoom button", async () => {
    const user = userEvent.setup()
    render(<Harness start={0} />)
    const zoom = within(dialog()).getByRole("button", { name: "Zoom In" })
    await user.click(zoom)
    expect(
      within(dialog()).getByRole("button", { name: "Zoom Out" })
    ).toHaveAttribute("aria-pressed", "true")
    // zoomed, the photo pans instead of stepping
    expect(
      within(dialog()).queryByRole("button", { name: "Next Photo" })
    ).toBeNull()
  })

  it("closes with the close button and Escape", async () => {
    const user = userEvent.setup()
    const spy = vi.fn()
    render(<Harness start={0} spy={spy} />)
    await user.click(within(dialog()).getByRole("button", { name: "Close" }))
    expect(spy).toHaveBeenLastCalledWith(null)
    expect(screen.queryByRole("dialog")).toBeNull()
    await user.click(screen.getByRole("button", { name: "Open" }))
    await user.keyboard("{Escape}")
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("shows one photo without a counter, arrows or thumbnails", () => {
    render(<Harness start={0} list={photos.slice(0, 1)} />)
    const d = dialog()
    expect(
      within(d).getByRole("img", { name: "Team 254’s robot" })
    ).toBeInTheDocument()
    expect(within(d).queryByText(/of/)).toBeNull()
    expect(within(d).queryByRole("button", { name: "Next Photo" })).toBeNull()
    expect(within(d).queryByRole("list", { name: "All photos" })).toBeNull()
  })
})
