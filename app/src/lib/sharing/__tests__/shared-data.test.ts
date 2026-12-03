import { describe, expect, it } from "vitest"
import {
  HIDE_SHARED,
  entryKey,
  oursWins,
  ownOnly,
  sharedLabel,
  visibleShared,
} from "../shared-data"

type Row = {
  id: string
  matchKey: string
  teamNumber: number
  sourceTeam?: number
  sharedHidden?: boolean
}
const ours: Row = { id: "a", matchKey: "qm1", teamNumber: 254 }
const theirsSame = {
  id: "b",
  matchKey: "qm1",
  teamNumber: 254,
  sourceTeam: 1678,
}
const theirsGap = {
  id: "c",
  matchKey: "qm2",
  teamNumber: 254,
  sourceTeam: 1678,
}
const hiddenEntry = { ...theirsGap, id: "d", sharedHidden: true }
const otherTeam = { ...theirsGap, id: "e", sourceTeam: 971 }
const rows: Row[] = [ours, theirsSame, theirsGap, hiddenEntry, otherTeam]
const on = { show: true, hiddenTeams: new Set([971]) }
const ids = (r: ReadonlyArray<{ id: string }>) => r.map((x) => x.id)

describe("shared data (features/sharing.md)", () => {
  it("hides every copy until the member turns it on (SH-8)", () => {
    expect(ids(visibleShared(rows, HIDE_SHARED))).toEqual(["a"])
  })

  it("hides hidden teams and hidden entries (SH-7)", () => {
    expect(ids(visibleShared(rows, on))).toEqual(["a", "b", "c"])
  })

  it("ours wins; theirs fills gaps (SH-6)", () => {
    expect(ids(oursWins(rows, on, entryKey))).toEqual(["a", "c"])
  })

  it("own-only drops all copies", () => {
    expect(ids(ownOnly(rows))).toEqual(["a"])
  })

  it("labels a copy with team and role, never a name", () => {
    expect(sharedLabel({ sourceTeam: 1678, sourceLabel: "Mentor" })).toBe(
      "Team 1678 · Mentor"
    )
    expect(sharedLabel({ sourceTeam: 1678 })).toBe("Team 1678")
    expect(sharedLabel({})).toBeNull()
  })
})
