/** El Salvador es UTC-6 todo el ano, sin horario de verano. */
const SV_OFFSET_MS = 6 * 3_600_000;

export type SvDate = { y: number; m: number; d: number };

export function toSvDate(at: Date): SvDate {
  const shifted = new Date(at.getTime() - SV_OFFSET_MS);
  return { y: shifted.getUTCFullYear(), m: shifted.getUTCMonth() + 1, d: shifted.getUTCDate() };
}

/** Ultimo segundo del dia local dado, como instante absoluto. */
export function svEndOfDay({ y, m, d }: SvDate): Date {
  return new Date(Date.UTC(y, m - 1, d, 23, 59, 59) + SV_OFFSET_MS);
}

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * `fecEmi` (YYYY-MM-DD) y `horEmi` (HH:mm:ss) en hora de El Salvador. Hacienda compara la
 * fecha y hora del documento contra su reloj: en UTC un DTE de la tarde saldria con fecha
 * del dia siguiente.
 */
export function formatSvDateTime(at: Date): { fecEmi: string; horEmi: string } {
  const shifted = new Date(at.getTime() - SV_OFFSET_MS);
  return {
    fecEmi: `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`,
    horEmi: `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}`,
  };
}

/** `fhProcesamiento` de Hacienda (dd/MM/yyyy HH:mm:ss, hora local) como instante; null si no lo es. */
export function parseMhDateTime(value: string | null | undefined): Date | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(value?.trim() ?? "");
  if (!match) return null;
  const [, d, m, y, hh, mm, ss] = match.map(Number);
  const at = new Date(Date.UTC(y, m - 1, d, hh, mm, ss) + SV_OFFSET_MS);
  return Number.isNaN(at.getTime()) ? null : at;
}
