import { afterEach, describe, expect, it } from "vitest"
import { parseTopic, setTopicRoot, topicRoot, topics } from "@/lib/mqtt/topics"
import {
  LEGACY_DB_NAME,
  activeTeam,
  adoptSessionTeam,
  dbNameFor,
  selectTeam,
  storedTopicRoot,
  teamFromHost,
} from "../team"
import type { StorageLike } from "../team"

function memory(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  }
}

afterEach(() => setTopicRoot("vscout/"))

describe("team routing on the device (features/multi-team.md MT-6, MT-15)", () => {
  it("reads the team from a team<number>. host", () => {
    expect(teamFromHost("team2276.vscout.app")).toBe(2276)
    expect(teamFromHost("TEAM0.localhost")).toBe(0)
    expect(teamFromHost("vscout.app")).toBeNull()
    expect(teamFromHost("myteam2276.vscout.app")).toBeNull()
  })

  it("the host wins over the picked team; nothing picked → null (the server's default)", () => {
    const s = memory()
    expect(activeTeam(s, "vscout.app")).toBeNull()
    selectTeam(1234, s)
    expect(activeTeam(s, "vscout.app")).toBe(1234)
    expect(activeTeam(s, "team2276.vscout.app")).toBe(2276)
  })

  it("the first team keeps the single-team database; other teams get their own", () => {
    const s = memory()
    expect(dbNameFor(null, s)).toBe(LEGACY_DB_NAME)
    expect(dbNameFor(2276, s)).toBe(LEGACY_DB_NAME)
    expect(dbNameFor(2276, s)).toBe(LEGACY_DB_NAME)
    expect(dbNameFor(1234, s)).toBe("vscout2-t1234")
  })

  it("a device with no team adopts the session's, keeping its existing database", () => {
    const s = memory()
    adoptSessionTeam(2276, "vscout/t/2276/", s)
    expect(activeTeam(s, "vscout.app")).toBe(2276)
    expect(dbNameFor(2276, s)).toBe(LEGACY_DB_NAME)
    expect(storedTopicRoot(2276, s)).toBe("vscout/t/2276/")
    expect(topicRoot()).toBe("vscout/t/2276/")
  })

  it("a session never moves a device that already picked a team", () => {
    const s = memory()
    selectTeam(1234, s)
    adoptSessionTeam(2276, null, s)
    expect(activeTeam(s, "vscout.app")).toBe(1234)
  })
})

describe("MQTT topic root (MT-9)", () => {
  it("roots every topic and parses only its own", () => {
    setTopicRoot("vscout/t/2276/")
    expect(topics.eventData("2026casj")).toBe(
      "vscout/t/2276/event/2026casj/data/#"
    )
    expect(topics.rpcRequest("u", "d")).toBe("vscout/t/2276/rpc/req/u/d")
    expect(parseTopic("vscout/t/2276/event/2026casj/data/scoutEntry")).toEqual({
      kind: "data",
      scope: "event",
      eventKey: "2026casj",
      entity: "scoutEntry",
    })
    expect(parseTopic("vscout/event/2026casj/data/scoutEntry")).toBeNull()
    expect(parseTopic("vscout/t/1234/sys/status")).toBeNull()
  })

  it("ignores a root that isn't vscout/ or vscout/t/<team>/", () => {
    setTopicRoot("other/")
    expect(topicRoot()).toBe("vscout/")
    setTopicRoot("vscout/t/#/")
    expect(topicRoot()).toBe("vscout/")
  })
})
