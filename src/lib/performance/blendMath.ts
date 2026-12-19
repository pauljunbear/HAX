export function mixLayerStrength(
  before: Uint8ClampedArray,
  filtered: Uint8ClampedArray,
  opacity: number,
  target = filtered
): void {
  const inv = 1 - opacity;
  for (let i = 0; i < before.length; i++) {
    target[i] = filtered[i] * opacity + before[i] * inv;
  }
}
