import { describe, expect, it } from "vitest"
import { parseAccountLines, skippedMessage } from "../utils/bulk-accounts"

describe("Add Several Accounts lines (MT-12)", () => {
  it("reads usernames with optional names, commas or tabs", () => {
    const r = parseAccountLines("Alex\nsam, Sam Rivera\n\n  jo\tJo Park  \n")
    expect(r.problems).toEqual([])
    expect(r.accounts).toEqual([
      { username: "alex", displayName: "" },
      { username: "sam", displayName: "Sam Rivera" },
      { username: "jo", displayName: "Jo Park" },
    ])
  })

  it("flags invalid and repeated usernames by line", () => {
    const r = parseAccountLines("alex\nbad name\nALEX\nx")
    expect(r.accounts).toHaveLength(1)
    expect(r.problems).toEqual([
      { line: 2, text: "bad name", reason: "invalid_username" },
      { line: 3, text: "ALEX", reason: "duplicate" },
      { line: 4, text: "x", reason: "invalid_username" },
    ])
  })

  it("explains skipped accounts", () => {
    expect(skippedMessage({ username: "alex", code: "username_taken" })).toBe(
      "@alex already has an account"
    )
    expect(skippedMessage({ username: "q", code: "other" })).toBe(
      "@q couldn’t be added"
    )
  })
})
