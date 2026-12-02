// Online backup: consistent copies of the server database (platform.db) and every team's database
// while the server keeps running (VACUUM INTO reads one snapshot; WAL writers aren't blocked). Each
// run writes one folder; the newest BACKUP_KEEP folders are kept.
//
//   npm run backup [-- <directory>]      default: $DATA_DIR/backups
// Media files under $DATA_DIR/teams/<n>/media are plain files: copy them with rsync alongside this.
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { loadConfig } from "../config.js"

process.umask(0o077)
const config = loadConfig()
const dir = resolve(process.argv[2] ?? join(config.DATA_DIR, "backups"))
const keep = Math.max(1, Number(process.env.BACKUP_KEEP ?? 14))
const stamp = new Date().toISOString().replace(/[:.]/g, "-")
const out = join(dir, `vscout-${stamp}`)
mkdirSync(out, { recursive: true, mode: 0o700 })

/** source file → name in the backup folder */
const sources: Array<[string, string]> = []
if (existsSync(join(config.DATA_DIR, "platform.db"))) sources.push([join(config.DATA_DIR, "platform.db"), "platform.db"])
const teamsDir = join(config.DATA_DIR, "teams")
if (existsSync(teamsDir))
  for (const n of readdirSync(teamsDir).filter((f) => /^\d+$/.test(f)).sort())
    if (existsSync(join(teamsDir, n, "vscout.db"))) sources.push([join(teamsDir, n, "vscout.db"), `team-${n}.db`])
// a server that hasn't started since the multi-team upgrade
if (existsSync(join(config.DATA_DIR, "vscout.db"))) sources.push([join(config.DATA_DIR, "vscout.db"), "vscout.db"])
if (!sources.length) {
  console.error(`nothing to back up in ${config.DATA_DIR}`)
  process.exit(1)
}

for (const [src, name] of sources) {
  const target = join(out, name)
  const db = new DatabaseSync(src, { readOnly: true })
  db.exec("PRAGMA busy_timeout = 10000")
  db.prepare("VACUUM INTO ?").run(target)
  db.close()
  chmodSync(target, 0o600)
  // verify each copy opens and is intact before pruning older backups
  const check = new DatabaseSync(target, { readOnly: true })
  const ok = (check.prepare("PRAGMA quick_check").get() as { quick_check: string }).quick_check
  check.close()
  if (ok !== "ok") {
    console.error(`backup ${target} failed its integrity check: ${ok}`)
    process.exit(1)
  }
}

const old = readdirSync(dir).filter((f) => /^vscout-/.test(f)).sort().reverse().slice(keep)
for (const f of old) rmSync(join(dir, f), { recursive: true, force: true })
console.log(`backup written: ${out} (${sources.map(([, n]) => n).join(", ")})${old.length ? `; removed ${old.length} older` : ""}`)
