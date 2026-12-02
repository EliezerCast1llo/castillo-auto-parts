import rows from "./actividades-economicas.json";

/** CAT-019 Codigo de actividad economica (774 actividades, libro oficial del 1 de julio de 2026). */
export type ActividadEconomica = { codigo: string; descripcion: string };

export const ACTIVIDADES_ECONOMICAS: ReadonlyArray<ActividadEconomica> =
  (rows as [string, string][]).map(([codigo, descripcion]) => ({ codigo, descripcion }));

const BY_CODE = new Map(ACTIVIDADES_ECONOMICAS.map((row) => [row.codigo, row]));

export function actividadEconomica(codigo: string): ActividadEconomica | undefined {
  return BY_CODE.get(codigo);
}
