// Online backup: a consistent copy of the database while the server keeps running (VACUUM INTO
// reads one snapshot; WAL writers aren't blocked). Keeps the newest BACKUP_KEEP copies.
//
//   npm run backup [-- <directory>]      default: $DATA_DIR/backups
// Media files under $DATA_DIR/media are plain files: copy them with rsync alongside this.
import { chmodSync, mkdirSync, readdirSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { loadConfig } from "../config.js"

process.umask(0o077)
const config = loadConfig()
const dir = resolve(process.argv[2] ?? join(config.DATA_DIR, "backups"))
const keep = Math.max(1, Number(process.env.BACKUP_KEEP ?? 14))
mkdirSync(dir, { recursive: true, mode: 0o700 })
const stamp = new Date().toISOString().replace(/[:.]/g, "-")
const target = join(dir, `vscout-${stamp}.db`)
const db = new DatabaseSync(join(config.DATA_DIR, "vscout.db"), { readOnly: true })
db.exec("PRAGMA busy_timeout = 10000")
db.prepare("VACUUM INTO ?").run(target)
db.close()
chmodSync(target, 0o600)
// verify the copy opens and is intact before pruning older ones
const check = new DatabaseSync(target, { readOnly: true })
const ok = (check.prepare("PRAGMA quick_check").get() as { quick_check: string }).quick_check
check.close()
if (ok !== "ok") {
  console.error(`backup ${target} failed its integrity check: ${ok}`)
  process.exit(1)
}
const old = readdirSync(dir).filter((f) => /^vscout-.*\.db$/.test(f)).sort().reverse().slice(keep)
for (const f of old) rmSync(join(dir, f))
console.log(`backup written: ${target}${old.length ? ` (removed ${old.length} older)` : ""}`)
