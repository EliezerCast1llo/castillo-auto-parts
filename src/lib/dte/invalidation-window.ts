import { svEndOfDay, toSvDate, type SvDate } from "./sv-time";

/**
 * Plazo para transmitir el evento de invalidacion, segun el Manual Funcional del Sistema de
 * Transmision v2.0, seccion VII:
 *
 * - Factura (01), Factura de Exportacion (11) y Sujeto Excluido (14): tres meses desde el
 *   Sello de Recepcion.
 * - CCF (03), notas (04, 05, 06), 07, 08, 09, 15 y los eventos de retorno y operaciones
 *   especiales: hasta el decimo dia habil del mes siguiente al periodo tributario del sello.
 *
 * Es orientacion para quien opera, nunca una compuerta: Hacienda es la autoridad y responde
 * "FECHA FUERA DE PLAZO PERMITIDO" (codigo 18) cuando el plazo vencio. Los dias habiles se
 * calculan con el calendario de la administracion publica (Ley de Asuetos, Vacaciones y
 * Licencias de los Empleados Publicos), que reproduce los dos ejemplos del manual; un asueto
 * decretado para un ano concreto no esta aqui.
 */
export type InvalidationWindow = {
  deadline: Date;
  /** Dias calendario que faltan, contando hoy como cero. */
  daysRemaining: number;
  expired: boolean;
};

const THREE_MONTHS = new Set(["01", "11", "14"]);
const TENTH_BUSINESS_DAY = new Set(["03", "04", "05", "06", "07", "08", "09", "15", "RETORNO", "OPERACIONES_ESPECIALES"]);

const utc = ({ y, m, d }: SvDate) => Date.UTC(y, m - 1, d);
const fromUtc = (ms: number): SvDate => {
  const t = new Date(ms);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
};

/** Domingo de Pascua (algoritmo gregoriano anonimo). */
function easter(y: number): SvDate {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  return { y, m: month, d: ((h + l - 7 * m + 114) % 31) + 1 };
}

const FIXED_HOLIDAYS = new Set(["5-1", "5-10", "6-17", "9-15", "11-2"]);

export function isSvBusinessDay(date: SvDate): boolean {
  const ms = utc(date);
  const weekday = new Date(ms).getUTCDay();
  if (weekday === 0 || weekday === 6) return false;
  if (FIXED_HOLIDAYS.has(`${date.m}-${date.d}`)) return false;
  // Vacaciones: 1 al 6 de agosto; 24 de diciembre al 2 de enero.
  if (date.m === 8 && date.d <= 6) return false;
  if ((date.m === 12 && date.d >= 24) || (date.m === 1 && date.d <= 2)) return false;
  // Semana Santa: ocho dias, del Lunes Santo al Lunes de Pascua.
  const sunday = utc(easter(date.y));
  return !(ms >= sunday - 6 * 86_400_000 && ms <= sunday + 86_400_000);
}

function tenthBusinessDayOfNextMonth(sealed: SvDate): SvDate {
  let cursor = Date.UTC(sealed.y, sealed.m, 1); // `m` ya es el mes siguiente en base cero
  for (let found = 0; ; cursor += 86_400_000) {
    if (isSvBusinessDay(fromUtc(cursor)) && ++found === 10) return fromUtc(cursor);
  }
}

function threeMonthsLater({ y, m, d }: SvDate): SvDate {
  const total = y * 12 + (m - 1) + 3;
  const year = Math.floor(total / 12), month = (total % 12) + 1;
  return { y: year, m: month, d: Math.min(d, new Date(Date.UTC(year, month, 0)).getUTCDate()) };
}

/** Null si el tipo no se conoce o el documento aun no tiene sello. */
export function invalidationWindow(documentType: string, sealedAt: Date | null | undefined, now: Date): InvalidationWindow | null {
  if (!sealedAt) return null;
  const sealed = toSvDate(sealedAt);
  const last = THREE_MONTHS.has(documentType) ? threeMonthsLater(sealed)
    : TENTH_BUSINESS_DAY.has(documentType) ? tenthBusinessDayOfNextMonth(sealed)
    : null;
  if (!last) return null;
  const deadline = svEndOfDay(last);
  const expired = now.getTime() > deadline.getTime();
  return {
    deadline,
    daysRemaining: expired ? 0 : Math.round((utc(last) - utc(toSvDate(now))) / 86_400_000),
    expired,
  };
}
