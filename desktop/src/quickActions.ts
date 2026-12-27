export function quickAction(input: string) {
  const match = input.trim().match(/^\/(history|история|lyrics_align|синхронизация)(?:\s+(.*))?$/iu)
  if (!match) return null
  return /^(history|история)$/iu.test(match[1])
    ? { type: 'history' as const, query: match[2]?.trim() || '' }
    : match[2]
      ? null
      : { type: 'lyrics_align' as const }
}
