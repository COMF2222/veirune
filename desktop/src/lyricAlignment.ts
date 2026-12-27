export function stampLines(text: string[], times: number[], duration: number) {
  if (
    !Number.isFinite(duration) ||
    !text.length ||
    text.length !== times.length ||
    times.some(
      (ms, i) =>
        !Number.isFinite(ms) || ms < 0 || ms >= duration || (i > 0 && Math.floor(ms) <= Math.floor(times[i - 1])),
    )
  )
    return null
  return text
    .map((line, i) => {
      const ms = Math.floor(times[i])
      return (
        '[' +
        String(Math.floor(ms / 60000)).padStart(2, '0') +
        ':' +
        String(Math.floor(ms / 1000) % 60).padStart(2, '0') +
        '.' +
        String(ms % 1000).padStart(3, '0') +
        ']' +
        line
      )
    })
    .join('\n')
}
