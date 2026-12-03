// Server admin errors → copy (writing-guidelines: say what happened and what to do).
import { ApiError, OfflineError } from "@/lib/api/errors"
import type { PlatformTeam } from "../api/platform-api"

export function platformMessage(error: unknown): string {
  if (error instanceof OfflineError)
    return "You’re offline. Try again when connected."
  if (error instanceof ApiError)
    switch (error.problem.code) {
      case "invalid_credentials":
        return "That username and password don’t match a server admin."
      case "rate_limited":
        return "Too many tries. Wait a few minutes, then try again."
      case "team_exists":
        return "That team is already on this server."
      case "default_team":
        return "The default team can’t be paused or deleted. Change DEFAULT_TEAM first."
      case "username_taken":
        return "That username is taken in this team."
      case "validation_failed":
        return "Check the fields and try again."
      case "token_invalid":
        return "Your server admin session ended. Sign in again."
      case "not_found":
        return "This server doesn’t have a server admin area. Update the backend."
    }
  return "Something went wrong. Try again."
}

export const isSessionEnded = (error: unknown) =>
  error instanceof ApiError && error.status === 401

export function statusText(t: PlatformTeam, now: number): string {
  const accounts =
    t.accounts === null
      ? ""
      : ` · ${t.accounts} ${t.accounts === 1 ? "account" : "accounts"}`
  if (t.status === "deleting") {
    const days = t.deleteAfter
      ? Math.max(0, Math.ceil((t.deleteAfter - now) / 86_400_000))
      : 0
    return `Deleting in ${days} ${days === 1 ? "day" : "days"}`
  }
  return `${t.status === "active" ? "Active" : "Paused"}${t.isDefault ? " · Default" : ""}${accounts}`
}
