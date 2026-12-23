import { createPrivateKey, generateKeyPairSync, randomBytes, sign } from "node:crypto"

// A self-signed certificate for one run of the controller, which serves only HTTPS. Its client
// trusts this certificate and nothing else, so it is also the proof that the client reached the
// controller it started. Node can sign and read certificates but not make one, so this writes the
// few DER structures one needs (RFC 5280).

const der = (tag: number, ...contents: ReadonlyArray<Uint8Array>): Buffer => {
  const body = Buffer.concat(contents)
  const size = body.length
  const length = size < 0x80
    ? Buffer.from([size])
    : size < 0x100
    ? Buffer.from([0x81, size])
    : Buffer.from([0x82, size >> 8, size & 0xff])
  return Buffer.concat([Buffer.from([tag]), length, body])
}
const sequence = (...contents: ReadonlyArray<Uint8Array>) => der(0x30, ...contents)
const oid = (...bytes: ReadonlyArray<number>) => der(0x06, Buffer.from(bytes))
const octets = (content: Uint8Array) => der(0x04, content)
const bits = (content: Uint8Array) => der(0x03, Buffer.from([0]), content)
const yes = der(0x01, Buffer.from([0xff]))
/** UTCTime, which covers years to 2049. */
const time = (at: Date) => der(0x17, Buffer.from(`${at.toISOString().replace(/[-:T]/g, "").slice(2, 14)}Z`, "ascii"))

const ecdsaWithSha256 = sequence(oid(0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02))
const commonName = (name: string) => sequence(der(0x31, sequence(oid(0x55, 0x04, 0x03), der(0x0c, Buffer.from(name, "utf8")))))

const DAY = 24 * 60 * 60 * 1000

export interface LoopbackCertificate {
  readonly certificate: string
  readonly key: string
}

/** A certificate for 127.0.0.1 and localhost, valid for a week around `now`. */
export const loopbackCertificate = (now: Date): LoopbackCertificate => {
  const pair = generateKeyPairSync("ec", {
    namedCurve: "P-256",
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  })
  const serial = randomBytes(16)
  // A serial number is a positive integer without leading zeros.
  serial[0] = (serial[0]! & 0x7f) | 0x40
  const name = commonName("Magnitude computer view")
  const names = sequence(der(0x82, Buffer.from("localhost", "ascii")), der(0x87, Buffer.from([127, 0, 0, 1])))
  const extensions = der(0xa3, sequence(
    // Basic constraints: not an authority.
    sequence(oid(0x55, 0x1d, 0x13), yes, octets(sequence())),
    // Extended key usage: server authentication.
    sequence(oid(0x55, 0x1d, 0x25), octets(sequence(oid(0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x01)))),
    sequence(oid(0x55, 0x1d, 0x11), octets(names)),
  ))
  const body = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, serial),
    ecdsaWithSha256,
    name,
    sequence(time(new Date(now.getTime() - DAY)), time(new Date(now.getTime() + 6 * DAY))),
    name,
    pair.publicKey,
    extensions,
  )
  const signed = sequence(body, ecdsaWithSha256, bits(sign("sha256", body, createPrivateKey(pair.privateKey))))
  return {
    certificate: `-----BEGIN CERTIFICATE-----\n${signed.toString("base64").replace(/(.{64})/g, "$1\n").trimEnd()}\n-----END CERTIFICATE-----\n`,
    key: pair.privateKey,
  }
}
