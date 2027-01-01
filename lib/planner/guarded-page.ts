/**
 * Reads one public web page whose address a visitor typed, and nothing else: the address must never lead into our own
 * systems. https only, on the usual port; a name, never a number; every address the name stands for must be public; the
 * connection goes to exactly those checked addresses; the same again after each redirect.
 */

import { lookup } from 'node:dns/promises'
import type { IncomingMessage } from 'node:http'
import { request } from 'node:https'
import { BlockList, isIP, type LookupFunction } from 'node:net'

/** For one page as a whole: name look-up, redirects and body included. */
const TIME_LIMIT_MS = 5_000
/** In bytes, counted as they are read. */
const SIZE_LIMIT = 2_000_000
const MAX_REDIRECTS = 3

/** The guard said no. The message is the reason, and never holds the address. */
export class Refused extends Error {}

// IPv4: everything that is not an ordinary public address.
const NOT_PUBLIC = new BlockList()
for (const [network, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local, and the cloud's metadata address
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
  ['168.63.129.16', 32], // metadata at another cloud, on a public number
] as const) NOT_PUBLIC.addSubnet(network, bits, 'ipv4')

// IPv6: only the public range, without the parts of it that can carry an IPv4 address or are kept for examples.
const PUBLIC_V6 = new BlockList()
PUBLIC_V6.addSubnet('2000::', 3, 'ipv6')
const NOT_PUBLIC_V6 = new BlockList()
for (const [network, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) {
  NOT_PUBLIC_V6.addSubnet(network, bits, 'ipv6')
}

function isPublic(address: string): boolean {
  const kind = isIP(address)
  if (kind === 4) return !NOT_PUBLIC.check(address, 'ipv4')
  return kind === 6 && PUBLIC_V6.check(address, 'ipv6') && !NOT_PUBLIC_V6.check(address, 'ipv6')
}

/** The URL parser has already turned every other way to write a number (decimal, hex, short) into a plain one. */
function checkedUrl(address: string, base?: URL): URL {
  let url: URL
  try {
    url = new URL(address, base)
  } catch {
    throw new Refused('not a web address')
  }
  const name = url.hostname
  if (url.protocol !== 'https:') throw new Refused('not https')
  if (url.username || url.password) throw new Refused('user name in the address')
  if (url.port) throw new Refused('other port')
  if (name.startsWith('[') || isIP(name)) throw new Refused('number instead of a name')
  if (name.endsWith('.') || !name.includes('.') || /\.(localhost|local|internal)$/.test(name)) {
    throw new Refused('not a public name')
  }
  return url
}

/** Asks for the page at the addresses that were just checked: Node is not left to look the name up a second time. */
async function ask(url: URL, signal: AbortSignal): Promise<IncomingMessage> {
  const addresses = await lookup(url.hostname, { all: true })
  if (addresses.length === 0 || !addresses.every(({ address }) => isPublic(address))) {
    throw new Refused('not a public network address')
  }
  signal.throwIfAborted()
  const checked: LookupFunction = (_name, options, done) =>
    options.all ? done(null, addresses) : done(null, addresses[0].address, addresses[0].family)

  return new Promise((resolve, reject) => {
    request(url, {
      agent: false, // a connection of its own, never one that is already open
      lookup: checked,
      signal,
      headers: { 'User-Agent': 'Leomayn-Report-Bot/1.0', Accept: 'text/html', 'Accept-Encoding': 'identity' },
    }).on('response', resolve).on('error', reject).end()
  })
}

async function follow(address: string, signal: AbortSignal): Promise<string | null> {
  let url = checkedUrl(address)
  for (let redirects = 0; ; redirects++) {
    const response = await ask(url, signal)
    const { statusCode = 0, headers } = response

    if ([301, 302, 303, 307, 308].includes(statusCode) && headers.location) {
      response.destroy()
      if (redirects === MAX_REDIRECTS) throw new Refused('too many redirects')
      url = checkedUrl(headers.location, url)
      continue
    }
    if (statusCode < 200 || statusCode > 299) {
      response.destroy()
      return null
    }
    if ((headers['content-encoding'] ?? 'identity') !== 'identity') {
      response.destroy()
      throw new Refused('packed answer')
    }

    const parts: Buffer[] = []
    let size = 0
    for await (const part of response) {
      size += part.length
      if (size > SIZE_LIMIT) throw new Refused('too large') // leaving the loop closes the connection
      parts.push(part)
    }
    return Buffer.concat(parts).toString('utf8')
  }
}

/** The page's text, or null when it does not answer well. Throws Refused when the guard says no. */
export async function readPublicPage(address: string): Promise<string | null> {
  const stop = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const tooSlow = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Refused('too slow'))
      stop.abort()
    }, TIME_LIMIT_MS)
  })
  try {
    return await Promise.race([follow(address, stop.signal), tooSlow])
  } finally {
    clearTimeout(timer)
    stop.abort()
  }
}
