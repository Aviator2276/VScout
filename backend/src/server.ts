// Entry point: config → teams → HTTP → MQTT (after HTTP is listening, REQUIREMENTS §9.8) → jobs.
import { writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { loadConfig, productionChecks } from "./config.js"
import { createFrontHandler } from "./platform/front.js"
import { buildPlatformApp, ensurePlatformAdmin } from "./platform/platform-app.js"
import { TeamRegistry, openPlatformDb } from "./platform/registry.js"
import { MqttConnection } from "./realtime/mqtt-link.js"
import { RpcServer } from "./realtime/rpc.js"

async function main() {
  // files we create (the databases, their WALs, media, backups) are readable by this user only
  process.umask(0o077)
  const config = loadConfig()

  // multi-team (features/multi-team.md): the server-wide database, then every team's runtime
  const registry = new TeamRegistry(config, openPlatformDb(config))
  registry.migrateLegacy((m) => console.log(`[vscout] ${m}`))
  registry.ensureFromConfig()
  await ensurePlatformAdmin(registry, config.PLATFORM_ADMIN_USERNAME, config.PLATFORM_ADMIN_PASSWORD)
  await registry.openAll()
  const home = await registry.open(registry.defaultTeam)
  const log = home.app.log
  for (const w of productionChecks(config, process.env).warnings)
    if (process.env.NODE_ENV === "production") log.warn(`config: ${w}`)
  if (!config.PLATFORM_ADMIN_USERNAME) log.warn("PLATFORM_ADMIN_USERNAME not set: no server admin, so teams can only come from TEAMS")
  log.info(`teams: ${registry.list().map((t) => `${t.number}${t.status === "active" ? "" : ` (${t.status})`}`).join(", ")}; default ${registry.defaultTeam}`)

  // first start: an admin account in the default team so someone can sign in and create the rest
  const s = home.s
  if (s.users.count() === 0) {
    const username = config.BOOTSTRAP_ADMIN_USERNAME ?? "admin"
    const { passphrase } = await s.users.create({
      username,
      displayName: "Admin",
      role: "admin",
      ...(config.BOOTSTRAP_ADMIN_PASSWORD ? { password: config.BOOTSTRAP_ADMIN_PASSWORD } : {}),
    })
    s.settings.userSettings(String(s.users.byUsername(username)?.id))
    if (config.BOOTSTRAP_ADMIN_PASSWORD) log.info(`created admin account "${username}" with BOOTSTRAP_ADMIN_PASSWORD`)
    else if (process.env.NODE_ENV === "production" && config.DATA_DIR !== ":memory:") {
      // never into the logs, which outlive the passphrase and are often shipped elsewhere
      const file = join(config.DATA_DIR, "initial-admin-passphrase.txt")
      writeFileSync(file, `${username}\n${passphrase}\n`, { mode: 0o600 })
      log.warn(`created admin account "${username}"; its passphrase is in ${file} (delete the file after signing in)`)
    } else console.log(`[vscout] created admin account "${username}" with passphrase: ${passphrase}  (shown once; change it after signing in)`)
  }
  for (const ek of config.TRACKED_EVENTS)
    if (!s.importer.trackedEvents().some((e) => e.eventKey === ek)) s.importer.track(ek, true)

  const platformApp = await buildPlatformApp(registry)
  const front = createFrontHandler(registry, platformApp, { trustForwardedHost: config.TRUST_PROXY !== false })
  const server = createServer((req, res) => {
    try {
      front(req, res)
    } catch (e) {
      log.error({ err: e }, "routing failed")
      if (!res.headersSent) res.writeHead(500).end()
    }
  })
  // behind a proxy, keep idle connections open longer than the proxy does
  server.keepAliveTimeout = 75_000
  server.headersTimeout = 80_000
  await new Promise<void>((resolve) => server.listen(config.PORT, config.HOST, resolve))
  log.info(`listening on ${config.HOST}:${config.PORT}`)

  let mqttConn: MqttConnection | null = null
  if (config.MQTT_URL) {
    const clientId = `vscout-api-${config.MQTT_INSTANCE_ID}`
    // keyed by the runtime too: a team closed while idle reopens as a new runtime
    const rpcs = new Map<number, { rt: unknown; rpc: RpcServer }>()
    mqttConn = new MqttConnection({
      url: config.MQTT_URL,
      clientId,
      username: config.MQTT_SERVICE_USERNAME,
      password: () => s.auth.serviceToken(config.MQTT_SERVICE_USERNAME, clientId),
      rpc: null,
      // vscout/rpc/req/… is the default team's; vscout/t/<team>/rpc/req/… another team's
      rpcFor: async (topic) => {
        const n = /^vscout\/t\/(\d{1,5})\//.exec(topic)?.[1]
        const team = n === undefined ? registry.defaultTeam : Number(n)
        const row = registry.get(team)
        if (!row || row.status !== "active") return null
        const rt = await registry.open(team)
        let entry = rpcs.get(team)
        if (!entry || entry.rt !== rt) {
          entry = { rt, rpc: new RpcServer(rt.s.guard, (o) => rt.app.inject(o), rt.ctx.rpcSecret, Date.now, rt.s.topicRoot) }
          rpcs.set(team, entry)
        }
        return entry.rpc
      },
      onConnect: () => void registry.opened().then((rs) => rs.forEach((r) => r.s.publisher.publishStatus())),
      log: (m, e) => log.info({ err: e }, m),
    })
    registry.attachMqtt(mqttConn)
    await mqttConn.start()
  } else log.warn("MQTT_URL not set: no live fan-out or RPC (clients still sync over HTTP and SSE)")

  await registry.startJobs()
  // teams marked for deletion are removed once their export window ends (MT-14)
  const purge = setInterval(() => {
    void registry.purgeDue().then(
      (gone) => gone.length && log.warn(`deleted teams after their export window: ${gone.join(", ")}`),
      (e: unknown) => log.error({ err: e }, "team purge failed")
    )
  }, 60 * 60_000)
  purge.unref()

  // a server with many teams: close the ones nobody uses (TEAM_IDLE_CLOSE_MINUTES)
  const idleMs = config.TEAM_IDLE_CLOSE_MINUTES * 60_000
  const idle = setInterval(() => {
    void registry.closeIdle(idleMs).then(
      (closed) => closed.length && log.info(`closed idle teams: ${closed.join(", ")}`),
      (e: unknown) => log.error({ err: e }, "closing idle teams failed")
    )
  }, Math.max(60_000, Math.min(idleMs, 5 * 60_000)))
  idle.unref()
  if (!idleMs) clearInterval(idle)

  let stopping = false
  const shutdown = async (signal: string, code = 0) => {
    if (stopping) return
    stopping = true
    log.info(`${signal}: shutting down`)
    // a hung close (a stuck socket, a job that won't finish) must not keep the process alive
    setTimeout(() => {
      log.error("shutdown took over 10 s; exiting")
      process.exit(code || 1)
    }, 10_000).unref()
    try {
      clearInterval(purge)
      clearInterval(idle)
      server.close()
      await mqttConn?.stop().catch(() => {})
      await registry.closeAll()
      server.closeAllConnections()
      await platformApp.close()
      registry.db.close()
    } catch (e) {
      log.error({ err: e }, "error during shutdown")
      code ||= 1
    }
    process.exit(code)
  }
  process.on("SIGTERM", () => void shutdown("SIGTERM"))
  process.on("SIGINT", () => void shutdown("SIGINT"))
  // a stray rejection is logged, not fatal (one failed import or push shouldn't drop every client);
  // an uncaught exception leaves state unknown, so close cleanly and let the supervisor restart us
  process.on("unhandledRejection", (e) => log.error({ err: e }, "unhandled rejection"))
  process.on("uncaughtException", (e) => {
    log.fatal({ err: e }, "uncaught exception")
    void shutdown("uncaughtException", 1)
  })
}

main().catch((e: unknown) => {
  console.error(e)
  process.exit(1)
})
