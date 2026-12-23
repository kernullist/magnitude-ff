import { X509Certificate } from "node:crypto"
import { createServer } from "node:https"
import type { AddressInfo } from "node:net"
import { describe, expect, it } from "vitest"
import { loopbackCertificate } from "./certificate"

const serve = async (key: string, cert: string) => {
  const server = createServer({ key, cert }, (_, response) => response.end("hello"))
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  return { url: `https://127.0.0.1:${(server.address() as AddressInfo).port}/`, close: () => server.close() }
}
const get = (url: string, ca: string) => fetch(url, { tls: { ca } } as RequestInit)

describe("loopback certificate", () => {
  it("is a certificate for this computer alone, valid now, and no authority", () => {
    const now = new Date("2026-12-23T03:04:05Z")
    const made = new X509Certificate(loopbackCertificate(now).certificate)
    expect(made.subjectAltName).toBe("DNS:localhost, IP Address:127.0.0.1")
    expect(new Date(made.validFrom).getTime()).toBeLessThan(now.getTime())
    expect(new Date(made.validTo).getTime()).toBeGreaterThan(now.getTime())
    expect(made.ca).toBe(false)
    expect(made.verify(made.publicKey)).toBe(true)
  })
  it("serves HTTPS to a client that trusts it, and to no client that trusts another", async () => {
    const mine = loopbackCertificate(new Date())
    const server = await serve(mine.key, mine.certificate)
    try {
      expect(await (await get(server.url, mine.certificate)).text()).toBe("hello")
      await expect(get(server.url, loopbackCertificate(new Date()).certificate)).rejects.toThrow()
    } finally {
      server.close()
    }
  })
  it("never repeats a key or a serial number", () => {
    const [a, b] = [loopbackCertificate(new Date()), loopbackCertificate(new Date())]
    expect(a.key).not.toBe(b.key)
    expect(new X509Certificate(a.certificate).serialNumber).not.toBe(new X509Certificate(b.certificate).serialNumber)
  })
})
