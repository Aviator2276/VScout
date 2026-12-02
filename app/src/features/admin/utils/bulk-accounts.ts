// "Add Several Accounts" (features/multi-team.md MT-12): one account per line, `username` or
// `username, Display Name` (a tab works too, for a column pasted from a spreadsheet).

export interface ParsedAccount {
  username: string
  displayName: string
}

export interface LineProblem {
  line: number
  text: string
  reason: "invalid_username" | "duplicate"
}

export interface ParsedAccounts {
  accounts: Array<ParsedAccount>
  problems: Array<LineProblem>
}

const USERNAME = /^[a-z0-9._-]{2,40}$/
export const MAX_ACCOUNTS = 200

export function parseAccountLines(text: string): ParsedAccounts {
  const accounts: Array<ParsedAccount> = []
  const problems: Array<LineProblem> = []
  const seen = new Set<string>()
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim()
    if (!line) return
    const split = line.search(/[,\t]/)
    const username = (split < 0 ? line : line.slice(0, split))
      .trim()
      .toLowerCase()
    const displayName =
      split < 0
        ? ""
        : line
            .slice(split + 1)
            .trim()
            .slice(0, 60)
    if (!USERNAME.test(username))
      problems.push({ line: i + 1, text: line, reason: "invalid_username" })
    else if (seen.has(username))
      problems.push({ line: i + 1, text: line, reason: "duplicate" })
    else {
      seen.add(username)
      accounts.push({ username, displayName })
    }
  })
  return { accounts, problems }
}

export function problemMessage(p: LineProblem): string {
  return p.reason === "duplicate"
    ? `Line ${p.line}: “${p.text}” is listed twice.`
    : `Line ${p.line}: “${p.text}” isn’t a valid username. Use 2–40 letters, digits, . _ or -.`
}

const SKIPPED: Record<string, string> = {
  username_taken: "already has an account",
  duplicate_in_list: "is listed twice",
  invalid_username: "isn’t a valid username",
}

export function skippedMessage(s: { username: string; code: string }): string {
  return `@${s.username} ${SKIPPED[s.code] ?? "couldn’t be added"}`
}
