/** Total en letras para `resumen.totalLetras`: 12550 centavos -> "CIENTO VEINTICINCO 50/100 DOLARES". */
const UNIDADES = ["", "UNO", "DOS", "TRES", "CUATRO", "CINCO", "SEIS", "SIETE", "OCHO", "NUEVE", "DIEZ", "ONCE", "DOCE", "TRECE", "CATORCE", "QUINCE", "DIECISEIS", "DIECISIETE", "DIECIOCHO", "DIECINUEVE", "VEINTE"];
const DECENAS = ["", "", "VEINTI", "TREINTA", "CUARENTA", "CINCUENTA", "SESENTA", "SETENTA", "OCHENTA", "NOVENTA"];
const CENTENAS = ["", "CIENTO", "DOSCIENTOS", "TRESCIENTOS", "CUATROCIENTOS", "QUINIENTOS", "SEISCIENTOS", "SETECIENTOS", "OCHOCIENTOS", "NOVECIENTOS"];

/** `apocope`: "UNO" pasa a "UN" delante de MIL o MILLONES ("VEINTIUN MIL", no "VEINTIUNO MIL"). */
function triplet(n: number, apocope: boolean): string {
  if (n === 0) return "";
  if (n === 100) return "CIEN";
  const parts: string[] = [];
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  if (hundreds > 0) parts.push(CENTENAS[hundreds]);
  if (rest > 0) {
    const one = apocope ? "UN" : "UNO";
    if (rest === 1) parts.push(one);
    else if (rest <= 20) parts.push(UNIDADES[rest]);
    else {
      const tens = Math.floor(rest / 10);
      const units = rest % 10;
      const unit = units === 1 ? one : UNIDADES[units];
      if (tens === 2) parts.push(`VEINTI${unit}`);
      else parts.push(units === 0 ? DECENAS[tens] : `${DECENAS[tens]} Y ${unit}`);
    }
  }
  return parts.join(" ");
}

export function totalEnLetras(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new RangeError("cents must be a non-negative integer");
  const whole = Math.floor(cents / 100);
  if (whole > 999_999_999) throw new RangeError("amount too large");
  const millions = Math.floor(whole / 1_000_000);
  const thousands = Math.floor((whole % 1_000_000) / 1_000);
  const units = whole % 1_000;

  const parts: string[] = [];
  if (millions > 0) parts.push(millions === 1 ? "UN MILLON" : `${triplet(millions, true)} MILLONES`);
  if (thousands > 0) parts.push(thousands === 1 ? "MIL" : `${triplet(thousands, true)} MIL`);
  if (units > 0) parts.push(triplet(units, false));
  // "UN MILLON DE DOLARES", pero "UN MILLON UNO ..." no lleva "DE".
  const exactMillions = millions > 0 && thousands === 0 && units === 0;
  const words = whole === 0 ? "CERO" : parts.join(" ");
  return `${words}${exactMillions ? " DE" : ""} ${String(cents % 100).padStart(2, "0")}/100 DÓLARES`;
}
