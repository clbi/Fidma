/**
 * Font loading (C-05). Text is laid out with whatever font the browser has;
 * when a web font arrives later, `onLoad` runs so layouts are dropped and
 * the canvas is drawn again with the right metrics.
 *
 * Fonts come from the server (bundled open fonts and uploaded fonts, F-09):
 * `register` adds a FontFace for a family, weight and style from a URL.
 */
export interface FontSource {
  /** Starts loading the font of a CSS font string if needed. True when it is ready now. */
  ensure(font: string): boolean
}

export class FontLoader implements FontSource {
  private state = new Map<string, 'loading' | 'ready' | 'failed'>()
  private readonly onLoad: () => void
  private readonly fonts: FontFaceSet | undefined

  constructor(onLoad: () => void = () => {}, fonts: FontFaceSet | undefined = globalThis.document?.fonts) {
    this.onLoad = onLoad
    this.fonts = fonts
  }

  ensure(font: string): boolean {
    const s = this.state.get(font)
    if (s) return s !== 'loading'
    if (!this.fonts) return true
    if (this.fonts.check(font)) {
      this.state.set(font, 'ready')
      return true
    }
    this.state.set(font, 'loading')
    this.fonts.load(font).then(
      (faces) => {
        this.state.set(font, faces.length > 0 ? 'ready' : 'failed')
        if (faces.length > 0) this.onLoad()
      },
      () => this.state.set(font, 'failed'),
    )
    return false
  }

  /** Adds a font file for a family. Text in that family is drawn again once it loads. */
  register(family: string, url: string, descriptors: FontFaceDescriptors = {}): void {
    if (!this.fonts || typeof FontFace === 'undefined') return
    const face = new FontFace(family, `url(${JSON.stringify(url)})`, descriptors)
    this.fonts.add(face)
    // Fonts of this family may have been checked before the face existed.
    for (const key of [...this.state.keys()]) if (key.includes(family)) this.state.delete(key)
    face.load().then(() => this.onLoad(), () => {})
  }
}
