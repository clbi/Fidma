import { useEffect } from 'react'
import type { FileDoc } from '../doc/file.ts'
import type { ImageUrls } from './export/run.ts'
import { ThumbnailUploader } from './thumbnail.ts'

/** Keeps the server's thumbnail of a file up to date while this person edits it (O-02). */
export function useThumbnails(file: FileDoc | null, fileId: string | null, images?: ImageUrls): void {
  useEffect(() => {
    if (!file || !fileId) return
    const uploader = new ThumbnailUploader(file, fileId, { images })
    return () => {
      void uploader.stop()
    }
  }, [file, fileId, images])
}
