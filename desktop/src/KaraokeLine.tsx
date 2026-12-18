export function KaraokeLine({ text, progress, className = '' }: { text: string; progress: number; className?: string }) {
  const chars = Array.from(text)
  const lit = Math.floor(chars.length * Math.max(0, Math.min(1, progress)))
  return <span className={`v-karaoke-line ${className}`} aria-label={text}>
    {chars.map((char, index) => (
      <span key={index} aria-hidden="true" className={index < lit ? 'is-lit' : 'is-dim'}>{char}</span>
    ))}
  </span>
}
