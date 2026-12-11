/**
 * Pruebas minimas de Hacienda para la acreditacion, en el ambiente de pruebas (00).
 *
 *   npm run dte:pruebas                  completa lo que falte y escribe el reporte
 *   npm run dte:pruebas -- --reporte     solo el reporte, sin emitir
 *   npm run dte:pruebas -- --maximo 20   como mucho 20 documentos nuevos en esta corrida
 *
 * Usa la base y el perfil fiscal de DATABASE_URL con DTE_MODE=mh (o mock, para ensayar). Se
 * niega si el perfil fiscal esta en produccion. Ver docs/dte/README.md.
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { db } from "../src/lib/db";
import { MINIMUM_TESTS } from "../src/lib/dte/test-suite-data";
import { TestSuiteError, runTestSuite, testSuiteCsv, testSuiteProgress, testSuiteRows } from "../src/lib/dte/test-suite";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const value = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };

async function main() {
  const limit = value("--maximo") ? Number(value("--maximo")) : undefined;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) throw new Error("--maximo debe ser un entero positivo");
  const progress = flag("--reporte") ? await testSuiteProgress() : await runTestSuite({ limit, log: (line) => console.log(line) });

  const out = resolve(value("--salida") ?? `dte-pruebas-${new Date().toISOString().slice(0, 10)}.csv`);
  writeFileSync(out, testSuiteCsv(await testSuiteRows()));
  console.log("\nPruebas con sello / mínimo:");
  for (const [kind, minimum] of Object.entries(MINIMUM_TESTS)) {
    const done = progress[kind as keyof typeof progress];
    console.log(`  ${kind.padEnd(13)} ${String(done).padStart(3)} / ${minimum}${done >= minimum ? "  ✓" : ""}`);
  }
  console.log("  Operaciones especiales: no aplica a esta tienda (confirmar con Hacienda).");
  console.log(`\nReporte: ${out}`);
}

main()
  .catch((error) => {
    if (error instanceof TestSuiteError) {
      const help: Record<TestSuiteError["code"], string> = {
        not_test_environment: "El perfil fiscal está en producción: las pruebas solo corren en el ambiente 00.",
        manual_mode: "DTE_MODE=manual: usa DTE_MODE=mh (o mock para ensayar).",
        profile_incomplete: "Completa el perfil fiscal en /admin/settings/fiscal.",
        too_many_rejections: "Hacienda rechazó varios seguidos: revisa el mensaje y el perfil antes de seguir.",
      };
      console.error(`\n${help[error.code]}\n${error.message}`);
    } else console.error(error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
