import { describe, expect, it } from "vitest"
import { wireTeamSettings } from "@/lib/contracts/team-settings"
import { hasTagPermission, tagNameProblem, tagNames } from "../tags"
import type { Tag } from "../tags"

const tags: Tag[] = [
  { id: "m", name: "Mentor", permissions: ["manageSharing"] },
  { id: "p", name: "Pit Crew", permissions: [] },
]

describe("tags (features/tags.md)", () => {
  it("names a person's tags in list order and skips deleted ones", () => {
    expect(tagNames(["p", "gone", "m"], tags)).toEqual(["Mentor", "Pit Crew"])
    expect(tagNames(undefined, tags)).toEqual([])
  })

  it("gives admins every permission and others their tags' permissions", () => {
    expect(hasTagPermission({ role: "admin" }, [], "manageSharing")).toBe(true)
    expect(
      hasTagPermission({ role: "scouter", tags: ["m"] }, tags, "manageSharing")
    ).toBe(true)
    expect(
      hasTagPermission({ role: "scouter", tags: ["p"] }, tags, "manageSharing")
    ).toBe(false)
    expect(
      hasTagPermission({ role: "guest", tags: ["m"] }, tags, "manageSharing")
    ).toBe(false)
    expect(hasTagPermission(null, tags, "manageSharing")).toBe(false)
  })

  it("checks a tag name", () => {
    expect(tagNameProblem(" ", tags)).toBe("Enter a name.")
    expect(tagNameProblem("pit crew", tags)).toBe(
      "A tag with this name already exists."
    )
    expect(tagNameProblem("Pit Crew", tags, "p")).toBeNull()
    expect(tagNameProblem("x".repeat(25), tags)).toBe(
      "Use 24 characters or fewer."
    )
  })

  it("drops permissions it doesn't know and keeps older servers working", () => {
    const base = {
      id: "team",
      rev: 2,
      updatedAt: "2026-03-20T16:00:00.000Z",
      teamNumber: 2276,
    }
    const r = wireTeamSettings.parse({
      ...base,
      tags: [
        { id: "m", name: "Mentor", permissions: ["manageSharing", "future"] },
      ],
    })
    expect(r.tags).toEqual([
      { id: "m", name: "Mentor", permissions: ["manageSharing"] },
    ])
    expect(wireTeamSettings.parse(base).tags).toBeUndefined()
  })
})
