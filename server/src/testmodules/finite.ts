/** Endliche Zahl, sonst fehlt der Wert. Kein Ersatz durch 0 oder 0,5. */
export function finite(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
