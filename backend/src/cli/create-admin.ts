// Create an admin account, or reset an existing account's passphrase and make it an active admin.
// The recovery path when every admin is locked out. Run it with the server stopped, or at least
// knowing that tokens already issued to the account stay valid until they expire.
//
//   npm run create-admin -- <username> [display name]
//   (prints a generated passphrase once; set VSCOUT_ADMIN_PASSWORD to choose one instead)
import { loadConfig } from "../config.js"
import { generatePassphrase } from "../lib/passwords.js"
import { createServices } from "../services.js"

async function main() {
  // files we create (the database, its WAL, media, backups) are readable by this user only
  process.umask(0o077)
  const [username, ...rest] = process.argv.slice(2)
  if (!username) {
    console.error("usage: create-admin <username> [display name]")
    process.exit(2)
  }
  const config = loadConfig()
  const s = createServices({ ...config, IMPORTS_ENABLED: false }, { log: () => {} })
  const chosen = process.env.VSCOUT_ADMIN_PASSWORD
  const existing = s.users.byUsername(username)
  let passphrase: string
  if (existing) {
    passphrase = chosen ?? generatePassphrase()
    await s.users.setPassword(existing.id, passphrase)
    s.users.update(existing.id, { role: "admin", active: true })
    // whoever held the old credentials is signed out everywhere
    s.users.invalidateTokens(existing.id)
    s.sessions.revokeUser(existing.id)
    console.log(`Reset "${username}": now an active admin.`)
  } else {
    const r = await s.users.create({ username, displayName: rest.join(" ") || username, role: "admin", ...(chosen ? { password: chosen } : {}) })
    s.settings.userSettings(String(r.user.id))
    passphrase = r.passphrase
    console.log(`Created admin "${username}".`)
  }
  if (!chosen) console.log(`Passphrase (shown once): ${passphrase}`)
  s.db.close()
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
