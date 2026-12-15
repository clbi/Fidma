/**
 * Images in a file (E-07): content-addressed by the SHA-256 of their bytes,
 * like the server's asset storage (F-09). Every image is kept in IndexedDB
 * so it shows at once and offline, and uploaded to the server when the file
 * lives there; image paints only store the hash.
 */
import { CSRF_HEADER } from '../api/client.ts'

export interface AssetStore {
  /** Stores an image and returns its hash. */
  put(blob: Blob): Promise<string>
  /** Where the image with this hash loads from, or null when it is nowhere. */
  url(hash: string): Promise<string | null>
}

/** Hex SHA-256 of the bytes, as the server computes it. */
export async function hashBlob(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

const DB_NAME = 'fidma-assets'
const STORE = 'images'

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

interface StoredImage {
  type: string
  bytes: ArrayBuffer
}

/** Images in this browser's IndexedDB, shared by all files. */
export class LocalAssetStore implements AssetStore {
  private db: Promise<IDBDatabase> | null = null
  private readonly urls = new Map<string, string>()

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1)
      req.onupgradeneeded = () => req.result.createObjectStore(STORE)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    return this.db
  }

  async put(blob: Blob, hash?: string): Promise<string> {
    const h = hash ?? (await hashBlob(blob))
    const db = await this.open()
    // Bytes and type rather than the Blob: stored blobs are unreliable in some browsers.
    const record: StoredImage = { type: blob.type, bytes: await blob.arrayBuffer() }
    await request(db.transaction(STORE, 'readwrite').objectStore(STORE).put(record, h))
    return h
  }

  async get(hash: string): Promise<Blob | null> {
    const db = await this.open()
    const record = (await request(db.transaction(STORE, 'readonly').objectStore(STORE).get(hash))) as StoredImage | undefined
    return record ? new Blob([record.bytes], { type: record.type }) : null
  }

  async url(hash: string): Promise<string | null> {
    const known = this.urls.get(hash)
    if (known) return known
    const blob = await this.get(hash).catch(() => null)
    if (!blob) return null
    const url = URL.createObjectURL(blob)
    this.urls.set(hash, url)
    return url
  }
}

/** Uploads to and loads from the server's asset storage of one file (F-09). */
export class ServerAssetStore implements AssetStore {
  private readonly fileId: string
  private readonly fetch: typeof fetch
  private readonly base: string

  constructor(fileId: string, options: { fetch?: typeof fetch; baseUrl?: string } = {}) {
    this.fileId = fileId
    this.fetch = options.fetch ?? ((...args) => fetch(...args))
    this.base = options.baseUrl ?? '/api/v1'
  }

  async put(blob: Blob): Promise<string> {
    const res = await this.fetch(`${this.base}/files/${encodeURIComponent(this.fileId)}/assets`, {
      method: 'POST',
      body: blob,
      credentials: 'same-origin',
      headers: { 'Content-Type': blob.type || 'application/octet-stream', [CSRF_HEADER]: '1' },
    })
    if (!res.ok) throw new Error(`upload failed with status ${res.status}`)
    const asset = (await res.json()) as { hash: string }
    return asset.hash
  }

  async url(hash: string): Promise<string | null> {
    return `${this.base}/files/${encodeURIComponent(this.fileId)}/assets/${hash}`
  }
}

/**
 * Keeps every image locally and uploads it to the server in the background.
 * Images load from the local copy when there is one, else from the server.
 * An upload that fails (offline, or a file that is not on the server) leaves
 * the local copy; `pending` lists the hashes not uploaded yet.
 */
export class FileAssets implements AssetStore {
  private readonly local: LocalAssetStore
  private readonly server: AssetStore | null
  readonly pending = new Set<string>()

  constructor(local: LocalAssetStore, server: AssetStore | null) {
    this.local = local
    this.server = server
  }

  async put(blob: Blob): Promise<string> {
    const hash = await hashBlob(blob)
    await this.local.put(blob, hash).catch(() => {})
    if (this.server) {
      this.pending.add(hash)
      this.server.put(blob).then(
        () => this.pending.delete(hash),
        () => {},
      )
    }
    return hash
  }

  async url(hash: string): Promise<string | null> {
    const local = await this.local.url(hash).catch(() => null)
    if (local) return local
    return this.server ? this.server.url(hash) : null
  }
}

/** Image types the server accepts. */
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']

export function isImageFile(file: File): boolean {
  return IMAGE_TYPES.includes(file.type)
}

/** Opens the browser's file picker for images. Resolves with nothing when cancelled. */
export function pickImageFiles(multiple: boolean): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = IMAGE_TYPES.join(',')
    input.multiple = multiple
    input.addEventListener('change', () => resolve([...(input.files ?? [])].filter(isImageFile)))
    input.addEventListener('cancel', () => resolve([]))
    input.click()
  })
}

/** Stores image files and reads their pixel sizes. Files that cannot be decoded are skipped. */
export async function importImageFiles(
  assets: AssetStore,
  files: readonly File[],
  onDecoded?: (hash: string, image: ImageBitmap) => void,
): Promise<Array<{ hash: string; width: number; height: number; name: string }>> {
  const out = []
  for (const file of files) {
    if (!isImageFile(file)) continue
    let bitmap: ImageBitmap
    try {
      bitmap = await createImageBitmap(file)
    } catch {
      continue
    }
    const hash = await assets.put(file)
    onDecoded?.(hash, bitmap)
    out.push({ hash, width: bitmap.width, height: bitmap.height, name: file.name })
  }
  return out
}
