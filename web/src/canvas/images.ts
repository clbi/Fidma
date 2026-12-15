/**
 * Images for image paints, by content hash (F-09 stores them). The renderer
 * asks for an image every frame; the first ask starts a load and returns
 * nothing, and `onLoad` asks for a redraw when it arrives.
 */
export interface ImageSource {
  /** The decoded image, or undefined while it loads or when it failed. */
  get(assetHash: string): (CanvasImageSource & { width: number; height: number }) | undefined
}

type Decoded = ImageBitmap | HTMLImageElement

/** Where an image is loaded from: a URL, or a promise of one (e.g. a blob URL from local storage); null when it is nowhere. */
export type AssetUrl = (assetHash: string) => string | null | Promise<string | null>

export class ImageCache implements ImageSource {
  private images = new Map<string, Decoded | 'loading' | 'failed'>()
  private readonly url: AssetUrl
  private readonly onLoad: () => void

  constructor(url: AssetUrl, onLoad: () => void = () => {}) {
    this.url = url
    this.onLoad = onLoad
  }

  get(assetHash: string): Decoded | undefined {
    const entry = this.images.get(assetHash)
    if (entry === undefined) {
      this.load(assetHash)
      return undefined
    }
    return typeof entry === 'string' ? undefined : entry
  }

  /** Puts a decoded image in the cache, e.g. right after a paste. */
  set(assetHash: string, image: Decoded): void {
    this.images.set(assetHash, image)
    this.onLoad()
  }

  private load(assetHash: string): void {
    this.images.set(assetHash, 'loading')
    const fail = () => {
      // An image set meanwhile (e.g. after a paste) wins over a failed load.
      if (this.images.get(assetHash) === 'loading') this.images.set(assetHash, 'failed')
    }
    let src: Promise<string | null>
    try {
      src = Promise.resolve(this.url(assetHash))
    } catch {
      src = Promise.resolve(null)
    }
    src.then((url) => {
      if (!url || this.images.get(assetHash) !== 'loading') return fail()
      const img = new Image()
      if (!url.startsWith('blob:') && !url.startsWith('data:')) img.crossOrigin = 'use-credentials'
      img.decoding = 'async'
      img.onload = () => {
        if (this.images.get(assetHash) !== 'loading') return
        this.images.set(assetHash, img)
        this.onLoad()
      }
      img.onerror = fail
      img.src = url
    }, fail)
  }
}
