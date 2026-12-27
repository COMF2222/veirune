export function seekStep(position: number, direction: number, fast: boolean, start: number, end: number) {
  return Math.round(Math.max(start, Math.min(end, position + Math.sign(direction) * (fast ? 15_000 : 5_000))))
}
