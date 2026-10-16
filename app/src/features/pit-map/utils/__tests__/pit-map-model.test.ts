import { describe, expect, it } from "vitest"
import type { WirePitMap } from "@/lib/contracts/pit-map"
import {
  dimmed,
  fitTransform,
  pitModel,
  pitStatus,
  searchPits,
  statusCounts,
  zoomAround,
} from "../pit-map-model"

const map: WirePitMap = {
  rev: 1,
  imageUrl: "https://api.test/pit-map.svg",
  width: 400,
  height: 200,
  pits: [{ teamNumber: 254, address: "A1", x: 0, y: 0, w: 50, h: 50 }],
  layout: {
    slots: [
      { address: "A1", x: 0, y: 0, w: 50, h: 50, teamNumber: 254 },
      { address: "A2", x: 50, y: 0, w: 50, h: 50, teamNumber: 2540 },
      { address: "A3", x: 100, y: 0, w: 50, h: 50, teamNumber: 1678 },
      { address: "B1", x: 0, y: 100, w: 50, h: 50, teamNumber: null },
    ],
    areas: [{ x: 200, y: 0, w: 100, h: 60, label: "Inspection" }],
    labels: [],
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
  [2540, "Poof Juniors"],
  [1678, "Citrus Circuits"],
])

describe("pit status (criterion 1)", () => {
  it("is done with both, partial with one, todo with neither, empty without a team", () => {
    expect(pitStatus(254, progress)).toBe("done")
    expect(pitStatus(1678, progress)).toBe("partial")
    expect(pitStatus(2540, progress)).toBe("todo")
    expect(pitStatus(null, progress)).toBe("empty")
    expect(statusCounts(pitModel(map).slots, progress)).toEqual({
      done: 1,
      partial: 1,
      todo: 1,
      empty: 1,
    })
  })

  it("dims by filter: To Do keeps todo and partial, Done keeps done (criterion 6)", () => {
    expect(dimmed("done", "todo")).toBe(true)
    expect(dimmed("partial", "todo")).toBe(false)
    expect(dimmed("empty", "todo")).toBe(true)
    expect(dimmed("partial", "done")).toBe(true)
    expect(dimmed("empty", "all")).toBe(false)
  })
})

describe("search (criterion 2)", () => {
  const slots = pitModel(map).slots
  it("ranks an exact number first, then number prefixes", () => {
    expect(searchPits(slots, "254", names).map((s) => s.teamNumber)).toEqual([
      254, 2540,
    ])
  })
  it("finds names and addresses, case-insensitively", () => {
    expect(searchPits(slots, "citrus", names)[0]?.teamNumber).toBe(1678)
    expect(searchPits(slots, "b1", names)[0]?.address).toBe("B1")
    expect(searchPits(slots, "  ", names)).toEqual([])
    expect(searchPits(slots, "zzz", names)).toEqual([])
  })
})

describe("view transform (criterion 3)", () => {
  it("fits the whole box inside the viewport, centered", () => {
    const t = fitTransform(
      { x: 0, y: 0, w: 400, h: 200 },
      { w: 224, h: 224 },
      12
    )
    expect(t.k).toBeCloseTo(0.5)
    // left edge at the margin, vertically centered
    expect(t.x).toBeCloseTo(12)
    expect(t.y + 100 * t.k).toBeCloseTo(112)
  })
  it("zooms around a point and clamps", () => {
    const t = zoomAround(
      { k: 1, x: 0, y: 0 },
      2,
      { x: 100, y: 50 },
      { min: 0.5, max: 4 }
    )
    expect(t).toEqual({ k: 2, x: -100, y: -50 })
    expect(zoomAround(t, 10, { x: 0, y: 0 }, { min: 0.5, max: 4 }).k).toBe(4)
  })
})

describe("legacy map without a layout (criterion 8)", () => {
  it("draws the team pits alone", () => {
    const m = pitModel({
      ...map,
      layout: undefined,
      width: undefined,
      height: undefined,
    })
    expect(m.slots).toEqual([
      { teamNumber: 254, address: "A1", x: 0, y: 0, w: 50, h: 50 },
    ])
    expect(m.areas).toEqual([])
    expect(m.width).toBe(50)
  })
})
