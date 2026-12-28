import init, { DecodedSignature } from 'shazamio-core/web/shazamio-core.js'
import binary from 'shazamio-core/web/shazamio-core_bg.wasm?url'

self.onmessage = async ({ data }: MessageEvent<string>) => {
  try {
    const raw = atob(data)
    const pcm = new Int16Array(Uint8Array.from(raw, c => c.charCodeAt(0)).buffer)
    if (pcm.length < 64000 || !pcm.some(v => Math.abs(v) > 20)) {
      self.postMessage({ error: 'silent' })
      return
    }
    await init(binary)
    const fingerprint = DecodedSignature.new(Float32Array.from(pcm, n => n / 32768), 16000, 1)
    try { self.postMessage({ uri: fingerprint.uri, samplems: fingerprint.samplems }) }
    finally { fingerprint.free() }
  } catch { self.postMessage({ error: 'signature' }) }
}
