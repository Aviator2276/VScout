// GET /platform/teams/:n/export: the team's SQLite file, saved through a temporary link.
import { getEnv } from "@/config/env"
import { downloadFile } from "@/lib/api/transport/http-download"

export async function exportTeam(token: string, team: number): Promise<void> {
  const { blob, name } = await downloadFile(
    getEnv().apiUrl,
    `/platform/teams/${team}/export`,
    { Authorization: `Bearer ${token}` },
    `vscout-team-${team}.db`
  )
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
