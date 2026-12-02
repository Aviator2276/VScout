// Runtime configuration, read once from the environment. Secrets (TBA/Nexus keys, JWT and VAPID
// keys) only ever come from here, never from the repo (REQUIREMENTS §12).
import { isAbsolute } from "node:path"
import { z } from "zod"

const bool = (fallback: boolean) =>
  z
    .string()
    .optional()
    .transform((v) =>
      v === undefined || v === "" ? fallback : /^(1|true|yes|on)$/i.test(v)
    )

const json = <T extends z.ZodType>(schema: T, fallback: z.infer<T>) =>
  z
    .string()
    .optional()
    .transform((v, ctx): z.infer<T> => {
      if (!v) return fallback
      try {
        return schema.parse(JSON.parse(v)) as z.infer<T>
      } catch {
        ctx.addIssue({ code: "custom", message: "invalid JSON" })
        return z.NEVER
      }
    })

const list = z
  .string()
  .optional()
  .transform((v) =>
    (v ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  )

const envSchema = z.object({
  PORT: z.coerce.number().int().default(8080),
  HOST: z.string().default("0.0.0.0"),
  LOG_LEVEL: z.string().default("info"),
  DATA_DIR: z.string().default("./data"),
  /** Public base of this API, e.g. https://api.example.org (media URLs are built from it) */
  PUBLIC_API_URL: z.string().url().default("http://localhost:8080"),
  /** PWA origin(s); the first one is used for push deep links */
  PWA_ORIGIN: list.transform((l) => (l.length ? l : ["http://localhost:3000"])),
  /**
   * Which X-Forwarded-For hops to believe (rate limits key on the client IP). Default: none, so a
   * client can't forge its IP. Behind one reverse proxy set `1`, or the proxy's address/CIDR list.
   */
  TRUST_PROXY: z
    .string()
    .optional()
    .transform((v): boolean | number | string => {
      const t = (v ?? "").trim()
      if (t === "" || /^(0|false|no|off)$/i.test(t)) return false
      if (/^(true|yes|on)$/i.test(t)) return true
      if (/^\d+$/.test(t)) return Number(t)
      return t
    }),
  COOKIE_SECURE: bool(true),

  MIN_CLIENT_VERSION: z.string().default("2.0.0-alpha.0"),
  ACTIVE_GAME_ID: z.string().default("2026-rebuilt"),
  GAME_SCHEMA_VERSIONS: json(z.record(z.string(), z.array(z.number().int())), {
    "2026-rebuilt": [1],
  }),
  /** FRC season year → the app's game id */
  GAME_IDS_BY_YEAR: json(z.record(z.string(), z.string()), {
    "2026": "2026-rebuilt",
  }),
  /** optional dir with <gameId>/schema.v<N>.json files published by the app */
  GAME_SCHEMAS_DIR: z.string().optional(),

  JWT_PRIVATE_KEY: z.string().optional(),
  ACCESS_TTL_SEC: z.coerce.number().int().min(60).default(900),
  REFRESH_TTL_DAYS: z.coerce.number().int().min(7).default(30),

  MQTT_URL: z.string().optional(),
  MQTT_INSTANCE_ID: z.string().default("1"),
  MQTT_SERVICE_USERNAME: z.string().default("vscout-api"),

  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().default("mailto:admin@example.org"),

  TBA_API_KEY: z.string().optional(),
  NEXUS_API_KEY: z.string().optional(),
  /** TBA event key → Nexus event key, for events Nexus names differently, e.g. {"2026gagr":"2026gagai1"} */
  NEXUS_EVENT_KEYS: json(z.record(z.string(), z.string()), {}),
  STATBOTICS_ENABLED: bool(true),
  IMPORTS_ENABLED: bool(true),
  /** events to track on first start (comma list); admins add more with POST /admin/events */
  TRACKED_EVENTS: list,

  BOOTSTRAP_ADMIN_USERNAME: z.string().optional(),
  BOOTSTRAP_ADMIN_PASSWORD: z.string().optional(),
})

export type Config = z.infer<typeof envSchema>

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env)
  if (!parsed.success) {
    const lines = parsed.error.issues.map(
      (i) => `  ${i.path.join(".")}: ${i.message}`
    )
    throw new Error(`Invalid configuration:\n${lines.join("\n")}`)
  }
  if (env.NODE_ENV === "production") {
    const { errors } = productionChecks(parsed.data, env)
    if (errors.length) throw new Error(`Invalid production configuration:\n${errors.map((e) => `  ${e}`).join("\n")}`)
  }
  return parsed.data
}

/**
 * What a production deployment must set (errors: refuse to start) or should set (warnings: logged
 * at startup). Defaults that are fine on a laptop (localhost URLs, a relative data dir, keys kept
 * in the database) quietly break or weaken a real deployment.
 */
export function productionChecks(c: Config, env: NodeJS.ProcessEnv): { errors: string[]; warnings: string[] } {
  const errors: string[] = []
  const warnings: string[] = []
  if (!env.PUBLIC_API_URL) errors.push("PUBLIC_API_URL is required (the API's public https URL; media links are built from it)")
  else if (!c.PUBLIC_API_URL.startsWith("https://")) errors.push("PUBLIC_API_URL must be https")
  if (!env.PWA_ORIGIN) errors.push("PWA_ORIGIN is required (the app's origin, for CORS and push links)")
  if (!isAbsolute(c.DATA_DIR)) errors.push("DATA_DIR must be an absolute path (a relative one depends on the working directory)")
  if (!c.COOKIE_SECURE) errors.push("COOKIE_SECURE must be true (the refresh cookie must never travel over http)")
  if (c.TRUST_PROXY === true) warnings.push("TRUST_PROXY=true believes every X-Forwarded-For hop; set the hop count (e.g. 1) or the proxy's address")
  if (!c.JWT_PRIVATE_KEY) warnings.push("JWT_PRIVATE_KEY is not set: the signing key is generated and kept in the database, so a database copy can mint tokens")
  if (!c.VAPID_PUBLIC_KEY || !c.VAPID_PRIVATE_KEY) warnings.push("VAPID keys are not set: they are generated and kept in the database")
  if (c.VAPID_SUBJECT === "mailto:admin@example.org") warnings.push("VAPID_SUBJECT is the placeholder; Apple rejects pushes without a real contact")
  if (!c.TBA_API_KEY) warnings.push("TBA_API_KEY is not set: events, teams and matches won't import")
  if (!c.MQTT_URL) warnings.push("MQTT_URL is not set: no live fan-out (clients still sync over HTTP and SSE)")
  return { errors, warnings }
}

/** A config for tests: in-memory friendly defaults, overridable. */
export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    ...loadConfig({
      DATA_DIR: ":memory:",
      PWA_ORIGIN: "https://app.test",
      PUBLIC_API_URL: "https://api.test",
      IMPORTS_ENABLED: "false",
      LOG_LEVEL: "silent",
    }),
    ...overrides,
  }
}
