/**
 * Images for image paints, by content hash (F-09 stores them). The renderer
 * asks for an image every frame; the first ask starts a load and returns
 * nothing, and `onLoad` asks for a redraw when it arrives.
 */
export interface ImageSource {
  /** The decoded image, or undefined while it loads or when it failed. */
  get(assetHash: string): CanvasImageSource & { width: number; height: number } | undefined
}

type Decoded = ImageBitmap | HTMLImageElement

export class ImageCache implements ImageSource {
  private images = new Map<string, Decoded | 'loading' | 'failed'>()
  private readonly url: (assetHash: string) => string
  private readonly onLoad: () => void

  constructor(url: (assetHash: string) => string, onLoad: () => void = () => {}) {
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
    const img = new Image()
    img.crossOrigin = 'use-credentials'
    img.decoding = 'async'
    img.onload = () => {
      this.images.set(assetHash, img)
      this.onLoad()
    }
    img.onerror = () => this.images.set(assetHash, 'failed')
    img.src = this.url(assetHash)
  }
}
