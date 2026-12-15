/**
 * What the Go server's JavaScript runtime (goja) lacks and Yjs needs:
 * UTF-8 TextEncoder and TextDecoder, and crypto.getRandomValues backed by
 * the host's `__randomBytes`. Browsers and Node have these already.
 */
const g = globalThis as Record<string, unknown>

if (typeof g.TextEncoder === 'undefined') {
  g.TextEncoder = class {
    readonly encoding = 'utf-8'
    encode(s = ''): Uint8Array {
      const out: number[] = []
      for (const ch of s) {
        let c = ch.codePointAt(0)!
        if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd
        if (c < 0x80) out.push(c)
        else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63))
        else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
        else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
      }
      return new Uint8Array(out)
    }
  }
}

if (typeof g.TextDecoder === 'undefined') {
  g.TextDecoder = class {
    readonly encoding = 'utf-8'
    decode(input?: Uint8Array | ArrayBuffer): string {
      if (!input) return ''
      const b = input instanceof Uint8Array ? input : new Uint8Array(input)
      let s = ''
      for (let i = 0; i < b.length; ) {
        const c = b[i++]
        let cp = 0xfffd
        if (c < 0x80) cp = c
        else if (c >= 0xc0 && c < 0xe0 && i < b.length) cp = ((c & 31) << 6) | (b[i++] & 63)
        else if (c >= 0xe0 && c < 0xf0 && i + 1 < b.length) cp = ((c & 15) << 12) | ((b[i++] & 63) << 6) | (b[i++] & 63)
        else if (c >= 0xf0 && i + 2 < b.length) cp = ((c & 7) << 18) | ((b[i++] & 63) << 12) | ((b[i++] & 63) << 6) | (b[i++] & 63)
        s += String.fromCodePoint(cp)
      }
      return s
    }
  }
}

if (typeof g.crypto === 'undefined') {
  const random = g.__randomBytes as ((n: number) => ArrayBuffer) | undefined
  g.crypto = {
    getRandomValues<T extends ArrayBufferView>(arr: T): T {
      const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength)
      const src = random ? new Uint8Array(random(bytes.length)) : null
      for (let i = 0; i < bytes.length; i++) bytes[i] = src ? src[i] : Math.floor(Math.random() * 256)
      return arr
    },
  }
}
