// Multi-team Phase 3 (REQUIREMENTS §17): teams on one server import the same events from TBA,
// Statbotics and Nexus with the server's keys, so their upstream requests are identical. This
// layer sits under every team's CachedFetcher and makes those one request:
// - identical GETs in flight at once share one upstream request;
// - a response stays fresh for `freshMs` (default 20 s, well under the live import intervals);
// - after that it revalidates with its own ETag / Last-Modified.
// It always answers 200 with the body (or the upstream error), never 304: each team's
// CachedFetcher keeps its own cache and decides "changed" by comparing bodies.
import type { Clock } from "../lib/clock.js"
import type { Fetcher } from "./http-cache.js"

interface Entry {
  etag: string | null
  lastModified: string | null
  contentType: string | null
  body: string
  fetchedAt: number
}

interface Answer {
  status: number
  body: string
  headers: Record<string, string>
}

const CONDITIONAL = new Set(["if-none-match", "if-modified-since"])

export function sharedFetcher(inner: Fetcher, clock: Clock, o: { freshMs?: number; maxEntries?: number } = {}): Fetcher {
  const freshMs = o.freshMs ?? 20_000
  const maxEntries = o.maxEntries ?? 500
  const entries = new Map<string, Entry>()
  const inflight = new Map<string, Promise<Answer>>()

  const toAnswer = (e: Entry): Answer => {
    const headers: Record<string, string> = {}
    if (e.etag) headers.etag = e.etag
    if (e.lastModified) headers["last-modified"] = e.lastModified
    if (e.contentType) headers["content-type"] = e.contentType
    return { status: 200, body: e.body, headers }
  }

  const store = (key: string, e: Entry) => {
    entries.delete(key) // re-insert, so Map order is least recently refreshed first
    entries.set(key, e)
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value
      if (oldest === undefined) break
      entries.delete(oldest)
    }
  }

  const load = async (key: string, url: string, init: Parameters<Fetcher>[1]): Promise<Answer> => {
    const cached = entries.get(key)
    const headers: Record<string, string> = {}
    for (const [k, v] of Object.entries(init.headers)) if (!CONDITIONAL.has(k.toLowerCase())) headers[k] = v
    if (cached?.etag) headers["If-None-Match"] = cached.etag
    if (cached?.lastModified) headers["If-Modified-Since"] = cached.lastModified
    const res = await inner(url, { headers, ...(init.signal ? { signal: init.signal } : {}) })
    if (res.status === 304 && cached) {
      const e = { ...cached, fetchedAt: clock.now() }
      store(key, e)
      return toAnswer(e)
    }
    const body = await res.text()
    if (!res.ok) return { status: res.status, body, headers: {} }
    const e: Entry = {
      etag: res.headers.get("etag"),
      lastModified: res.headers.get("last-modified"),
      contentType: res.headers.get("content-type"),
      body,
      fetchedAt: clock.now(),
    }
    store(key, e)
    return toAnswer(e)
  }

  return async (url, init) => {
    const key = keyFor(url, init.headers)
    const fresh = entries.get(key)
    let answer: Answer
    if (fresh && clock.now() - fresh.fetchedAt < freshMs) {
      answer = toAnswer(fresh)
    } else {
      let p = inflight.get(key)
      if (!p) {
        p = load(key, url, init).finally(() => inflight.delete(key))
        inflight.set(key, p)
      }
      answer = await p
    }
    return new Response(answer.body, { status: answer.status, headers: answer.headers })
  }
}

/** The URL plus every header that changes the answer (the keys among them), never the conditional ones. */
function keyFor(url: string, headers: Record<string, string>): string {
  const h = Object.entries(headers)
    .map(([k, v]) => [k.toLowerCase(), v] as const)
    .filter(([k]) => !CONDITIONAL.has(k))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `${url}\n${JSON.stringify(h)}`
}
