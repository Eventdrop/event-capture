import { videoPolicies } from './video'

export const selectionLimit = 150_000_000

export async function compressMessage(file: File, signal: AbortSignal, progress: (percent: number) => void) {
  const { Input, BlobSource, ALL_FORMATS, Output, BufferTarget, Mp4OutputFormat, WebMOutputFormat, Conversion } =
    await import('mediabunny')
  signal.throwIfAborted()
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  try {
    const video = await input.getPrimaryVideoTrack()
    const audio = await input.getPrimaryAudioTrack()
    if (!video) throw new Error('No video')
    const width = await video.getDisplayWidth()
    const height = await video.getDisplayHeight()
    const scale = Math.min(1, 1280 / Math.max(width, height), 720 / Math.min(width, height))
    const even = (n: number) => Math.max(2, 2 * Math.round(n * scale / 2))
    // Preserve compatible audio packets. Never silently drop the voice track.
    for (const mp4 of [true, false]) {
      signal.throwIfAborted()
      const target = new BufferTarget()
      const output = new Output({ target, format: mp4 ? new Mp4OutputFormat() : new WebMOutputFormat() })
      const conversion = await Conversion.init({
        input, output, tracks: 'primary', tags: {}, showWarnings: false,
        video: {
          codec: mp4 ? 'avc' : 'vp8', bitrate: 4_000_000, frameRate: 30,
          width: even(width), height: even(height), fit: 'contain',
          allowTransformationMetadata: false, forceTranscode: true,
        },
        audio: { codec: mp4 ? 'aac' : 'opus' },
      })
      if (!conversion.isValid || !conversion.utilizedTracks.includes(video) ||
        (audio && !conversion.utilizedTracks.includes(audio))) continue
      signal.throwIfAborted()
      const cancel = () => { void conversion.cancel().catch(() => {}) }
      signal.addEventListener('abort', cancel, { once: true })
      let last = 0
      conversion.onProgress = fraction => {
        const value = Math.min(99, Math.floor(fraction * 100))
        if (value > last) progress(last = value)
      }
      try {
        await conversion.execute()
      } finally {
        signal.removeEventListener('abort', cancel)
      }
      signal.throwIfAborted()
      const bytes = target.buffer
      if (!bytes?.byteLength || bytes.byteLength > videoPolicies.video_message.maxSizeBytes) {
        throw new Error('Invalid compressed size')
      }
      const ext = mp4 ? 'mp4' : 'webm'
      const result = new File([bytes], 'message.' + ext, { type: 'video/' + ext })
      const check = new Input({ source: new BlobSource(result), formats: ALL_FORMATS })
      try {
        if (!await check.getPrimaryVideoTrack() || (audio && !await check.getPrimaryAudioTrack())) {
          throw new Error('Incomplete output')
        }
      } finally { check.dispose() }
      progress(100)
      return result
    }
    throw new Error('No compatible encoder')
  } finally { input.dispose() }
}
