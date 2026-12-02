// MQTT 5 request/response (REQUIREMENTS §9.10). Each request becomes an in-process HTTP request
// through the same Fastify routes, so status codes, problem bodies, idempotency, the version gate
// and authorization filtering are identical on both transports.
import { z } from "zod"
import type { Guard } from "../auth/guard.js"
import { HTTP_ONLY } from "../lib/http-only.js"
import { HttpProblem } from "../lib/problem.js"

export const MAX_RPC_REQUEST = 256 * 1024
export const MAX_RPC_RESPONSE = 1024 * 1024

const rpcRequest = z.object({
  v: z.literal(1),
  id: z.string().min(1).max(64),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  path: z.string().startsWith("/").max(2000),
  query: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional(),
  headers: z.record(z.string(), z.string()).default({}),
  body: z.unknown().optional(),
})

export interface InjectResult {
  statusCode: number
  headers: Record<string, string | string[] | number | undefined>
  body: string
}

export type Inject = (opts: {
  method: string
  url: string
  headers: Record<string, string>
  payload?: string
}) => Promise<InjectResult>

export interface RpcReply {
  topic: string
  payload: string
  correlationData?: Buffer
}

const PASS_HEADERS = ["authorization", "idempotency-key", "x-client-version", "if-match", "if-none-match"]
const RETURN_HEADERS: Record<string, string> = {
  "content-type": "Content-Type",
  date: "Date",
  "retry-after": "Retry-After",
  etag: "ETag",
  "x-request-id": "X-Request-Id",
}

const problemBody = (status: number, code: string, detail?: string) => ({
  type: `https://vscout.app/errors/${code}`,
  title: code,
  status,
  code,
  ...(detail ? { detail } : {}),
})

/** how long one RPC may take before it is answered 504 (and its inject abandoned) */
const RPC_TIMEOUT_MS = 15_000
/** requests one user may have in flight at once */
const MAX_INFLIGHT_PER_USER = 8
const MAX_ANSWERED = 20_000

export class RpcServer {
  private answered = new Map<string, number>()
  private inflight = new Map<string, number>()

  constructor(
    private guard: Guard,
    private inject: Inject,
    private rpcSecret: string,
    private now: () => number = Date.now,
    /** the team's topic root (multi-team MT-9): `vscout/` or `vscout/t/<team>/` */
    private topicRoot = "vscout/"
  ) {}

  /** Handles one request message; returns the reply to publish (or null to drop it). */
  async handle(topic: string, payload: Buffer, correlationData?: Buffer): Promise<RpcReply | null> {
    if (!topic.startsWith(`${this.topicRoot}rpc/req/`)) return null
    const m = /^([^/]+)\/([^/]+)$/.exec(topic.slice(`${this.topicRoot}rpc/req/`.length))
    if (!m) return null
    const [, userId, deviceId] = m as unknown as [string, string, string]
    // replies only ever go to the requester's own response topic, under the same team root
    const replyTopic = `${this.topicRoot}rpc/res/${userId}/${deviceId}`
    const respond = (id: string, status: number, body: unknown, headers: Record<string, string> = {}): RpcReply => ({
      topic: replyTopic,
      payload: JSON.stringify({
        v: 1,
        id,
        status,
        headers: { "Content-Type": status >= 400 ? "application/problem+json" : "application/json", Date: new Date(this.now()).toUTCString(), ...headers },
        body: body ?? null,
      }),
      ...(correlationData ? { correlationData } : {}),
    })
    let raw: unknown
    try {
      raw = JSON.parse(payload.toString("utf8"))
    } catch {
      return null
    }
    const idGuess = typeof (raw as { id?: unknown })?.id === "string" ? String((raw as { id: string }).id).slice(0, 64) : null
    if (payload.length > MAX_RPC_REQUEST)
      return idGuess ? respond(idGuess, 413, problemBody(413, "rpc_too_large", "Request over 256 KB; send it over HTTP")) : null
    const parsed = rpcRequest.safeParse(raw)
    if (!parsed.success) return idGuess ? respond(idGuess, 400, problemBody(400, "validation_failed", "Malformed RPC request")) : null
    const req = parsed.data

    // never answer one id twice (a redelivered QoS 1 message)
    const seenKey = `${userId}/${req.id}`
    this.sweep()
    if (this.answered.has(seenKey)) return null
    this.answered.set(seenKey, this.now())

    const headers: Record<string, string> = {}
    for (const [k, v] of Object.entries(req.headers)) if (PASS_HEADERS.includes(k.toLowerCase())) headers[k.toLowerCase()] = v

    // authorize from the token in the request, never from the topic alone
    try {
      const p = await this.guard.fromHeader(headers.authorization)
      if (p.id !== userId || p.cid !== `vscout-${userId}-${deviceId}`)
        return respond(req.id, 403, problemBody(403, "forbidden", "Token doesn't match this RPC topic"))
    } catch (e) {
      if (e instanceof HttpProblem) return respond(req.id, e.status, e.body())
      throw e
    }

    // only plain paths, checked here before any routing: an encoded or dotted path could otherwise
    // reach an HTTP-only route (auth, uploads, the SSE stream) once the router decodes it
    if (/[%\\]|\/\.{1,2}(\/|$)|\/\//.test(req.path.split("?")[0] ?? "") || HTTP_ONLY.some((re) => re.test(req.path.split("?")[0] ?? "")))
      return respond(req.id, 404, problemBody(404, "not_found", "This endpoint is HTTP-only"))
    const busy = this.inflight.get(userId) ?? 0
    if (busy >= MAX_INFLIGHT_PER_USER)
      return respond(req.id, 429, problemBody(429, "rate_limited", "Too many requests in flight"), { "Retry-After": "1" })
    this.inflight.set(userId, busy + 1)
    try {
      return await this.dispatch(req, headers, respond)
    } finally {
      const left = (this.inflight.get(userId) ?? 1) - 1
      if (left > 0) this.inflight.set(userId, left)
      else this.inflight.delete(userId)
    }
  }

  private async dispatch(
    req: z.infer<typeof rpcRequest>,
    headers: Record<string, string>,
    respond: (id: string, status: number, body: unknown, headers?: Record<string, string>) => RpcReply
  ): Promise<RpcReply> {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(req.query ?? {})) for (const one of Array.isArray(v) ? v : [v]) qs.append(k, one)
    const url = `/api/v1${req.path}${qs.size ? `${req.path.includes("?") ? "&" : "?"}${qs.toString()}` : ""}`
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), RPC_TIMEOUT_MS)
    })
    const res = await Promise.race([this.inject({
      method: req.method,
      url,
      headers: {
        ...headers,
        "x-vscout-rpc": this.rpcSecret,
        ...(req.body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(req.body !== undefined ? { payload: JSON.stringify(req.body) } : {}),
    }), timeout]).finally(() => clearTimeout(timer))
    if (!res) return respond(req.id, 504, problemBody(504, "rpc_timeout", "The request took too long; retry over HTTP"))
    let body: unknown = null
    if (res.body) {
      try {
        body = JSON.parse(res.body)
      } catch {
        body = res.body
      }
    }
    const outHeaders: Record<string, string> = {}
    for (const [k, v] of Object.entries(res.headers)) {
      const name = RETURN_HEADERS[k.toLowerCase()]
      if (name && v !== undefined) outHeaders[name] = Array.isArray(v) ? v.join(", ") : String(v)
    }
    const reply = respond(req.id, res.statusCode, body, outHeaders)
    if (Buffer.byteLength(reply.payload) > MAX_RPC_RESPONSE)
      return respond(req.id, 413, problemBody(413, "rpc_too_large", "Response over 1 MiB; ask over HTTP"))
    return reply
  }

  private sweep() {
    if (this.answered.size < 5000) return
    const cutoff = this.now() - 10 * 60_000
    for (const [k, t] of this.answered) if (t < cutoff) this.answered.delete(k)
    // still flooded: forget the oldest ids (a redelivery that old is long past its expiry)
    for (const k of this.answered.keys()) {
      if (this.answered.size <= MAX_ANSWERED) break
      this.answered.delete(k)
    }
  }
}
