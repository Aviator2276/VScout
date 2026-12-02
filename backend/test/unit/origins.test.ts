import { describe, expect, it } from "vitest"
import { corsOrigins, originAllowed, pwaOriginFor } from "../../src/config.js"

describe("PWA_ORIGIN wildcards (team subdomains)", () => {
  const origins = ["https://*.vscout.app", "http://localhost:3000"]

  it("matches one host label, nothing more", () => {
    expect(originAllowed(origins, "https://team2276.vscout.app")).toBe(true)
    expect(originAllowed(origins, "http://localhost:3000")).toBe(true)
    expect(originAllowed(origins, "https://a.b.vscout.app")).toBe(false)
    expect(originAllowed(origins, "https://evil.app/.vscout.app")).toBe(false)
    expect(originAllowed(origins, "https://team2276.vscout.app.evil.com")).toBe(false)
    expect(originAllowed(origins, "http://team2276.vscout.app")).toBe(false)
  })

  it("gives cors a RegExp for wildcard entries", () => {
    const [w, exact] = corsOrigins(origins)
    expect(w).toBeInstanceOf(RegExp)
    expect(exact).toBe("http://localhost:3000")
  })

  it("push links open the team's own subdomain", () => {
    expect(pwaOriginFor(origins, { number: 2276, isDefault: false })).toBe("https://team2276.vscout.app")
    expect(pwaOriginFor(["https://app.vscout.app"], { number: 2276, isDefault: false })).toBe("https://app.vscout.app")
  })
})
