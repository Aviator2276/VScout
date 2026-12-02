// Entry point: config → services → HTTP → MQTT (after HTTP is listening, REQUIREMENTS §9.8) → jobs.
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { buildApp } from "./app.js"
import { loadConfig, productionChecks } from "./config.js"
import { MqttConnection } from "./realtime/mqtt-link.js"
import { RpcServer } from "./realtime/rpc.js"
import { createServices } from "./services.js"

async function main() {
  // files we create (the database, its WAL, media, backups) are readable by this user only
  process.umask(0o077)
  const config = loadConfig()
  const s = createServices(config)
  const { app, ctx } = await buildApp(s)
  for (const w of productionChecks(config, process.env).warnings)
    if (process.env.NODE_ENV === "production") app.log.warn(`config: ${w}`)

  // first start: an admin account so someone can sign in and create the rest
  if (s.users.count() === 0) {
    const username = config.BOOTSTRAP_ADMIN_USERNAME ?? "admin"
    const { passphrase } = await s.users.create({
      username,
      displayName: "Admin",
      role: "admin",
      ...(config.BOOTSTRAP_ADMIN_PASSWORD ? { password: config.BOOTSTRAP_ADMIN_PASSWORD } : {}),
    })
    s.settings.userSettings(String(s.users.byUsername(username)?.id))
    if (config.BOOTSTRAP_ADMIN_PASSWORD) app.log.info(`created admin account "${username}" with BOOTSTRAP_ADMIN_PASSWORD`)
    else if (process.env.NODE_ENV === "production" && config.DATA_DIR !== ":memory:") {
      // never into the logs, which outlive the passphrase and are often shipped elsewhere
      const file = join(config.DATA_DIR, "initial-admin-passphrase.txt")
      writeFileSync(file, `${username}\n${passphrase}\n`, { mode: 0o600 })
      app.log.warn(`created admin account "${username}"; its passphrase is in ${file} (delete the file after signing in)`)
    } else console.log(`[vscout] created admin account "${username}" with passphrase: ${passphrase}  (shown once; change it after signing in)`)
  }
  for (const ek of config.TRACKED_EVENTS)
    if (!s.importer.trackedEvents().some((e) => e.eventKey === ek)) s.importer.track(ek, true)

  await app.listen({ port: config.PORT, host: config.HOST })

  let mqttConn: MqttConnection | null = null
  if (config.MQTT_URL) {
    const clientId = `vscout-api-${config.MQTT_INSTANCE_ID}`
    const rpc = new RpcServer(s.guard, (o) => app.inject(o), ctx.rpcSecret)
    mqttConn = new MqttConnection({
      url: config.MQTT_URL,
      clientId,
      username: config.MQTT_SERVICE_USERNAME,
      password: () => s.auth.serviceToken(config.MQTT_SERVICE_USERNAME, clientId),
      rpc,
      onConnect: () => s.publisher.publishStatus(),
      log: (m, e) => app.log.info({ err: e }, m),
    })
    s.publisher.attach(mqttConn)
    await mqttConn.start()
  } else app.log.warn("MQTT_URL not set: no live fan-out or RPC (clients still sync over HTTP and SSE)")

  s.scheduler.start()

  let stopping = false
  const shutdown = async (signal: string, code = 0) => {
    if (stopping) return
    stopping = true
    app.log.info(`${signal}: shutting down`)
    // a hung close (a stuck socket, a job that won't finish) must not keep the process alive
    setTimeout(() => {
      app.log.error("shutdown took over 10 s; exiting")
      process.exit(code || 1)
    }, 10_000).unref()
    try {
      s.publisher.stop()
      s.sse.closeAll()
      await mqttConn?.stop().catch(() => {})
      await app.close()
      await s.scheduler.stop()
      s.db.close()
    } catch (e) {
      app.log.error({ err: e }, "error during shutdown")
      code ||= 1
    }
    process.exit(code)
  }
  process.on("SIGTERM", () => void shutdown("SIGTERM"))
  process.on("SIGINT", () => void shutdown("SIGINT"))
  // a stray rejection is logged, not fatal (one failed import or push shouldn't drop every client);
  // an uncaught exception leaves state unknown, so close cleanly and let the supervisor restart us
  process.on("unhandledRejection", (e) => app.log.error({ err: e }, "unhandled rejection"))
  process.on("uncaughtException", (e) => {
    app.log.fatal({ err: e }, "uncaught exception")
    void shutdown("uncaughtException", 1)
  })
}

main().catch((e: unknown) => {
  console.error(e)
  process.exit(1)
})
