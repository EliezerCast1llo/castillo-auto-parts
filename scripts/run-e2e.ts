import { verifyDemoProductionStartup } from "./demo-startup-smoke";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { PrismaClient } from "@prisma/client";

const demo = process.argv.includes("--demo");
const baseDatabaseUrl = process.env.E2E_DATABASE_URL || process.env.DATABASE_URL;

if (!baseDatabaseUrl) {
  console.error("Missing DATABASE_URL or E2E_DATABASE_URL for E2E tests.");
  process.exit(1);
}

const schemaName = buildSchemaName(process.env.E2E_DATABASE_SCHEMA);
const isolatedDatabaseUrl = withSchema(baseDatabaseUrl, schemaName);
const baseDatabaseUrlWithoutSchema = withoutSchema(baseDatabaseUrl);
const e2ePort = process.env.E2E_PORT || process.env.PLAYWRIGHT_PORT || "3100";
const e2eBaseUrl = process.env.PLAYWRIGHT_BASE_URL || `http://localhost:${e2ePort}`;
const e2eEnv: NodeJS.ProcessEnv = {
  ...process.env,
  SITE_MODE: demo ? "demo" : "",
  ALLOW_MOCK_PAYMENT_IN_E2E: "true",
  ADMIN_ACCESS_PASSWORD: process.env.E2E_ADMIN_ACCESS_PASSWORD || "e2e-admin-password-for-local-runs",
  ADMIN_ACCESS_SECRET:
    process.env.E2E_ADMIN_ACCESS_SECRET ||
    process.env.ADMIN_ACCESS_SECRET ||
    "e2e-admin-secret-at-least-32-characters-long",
  AUTH_TRUST_HOST: "1",
  DATABASE_URL: isolatedDatabaseUrl,
  DIRECT_DATABASE_URL: isolatedDatabaseUrl,
  // Firmador y Hacienda simulados en proceso; solo se permite con la base aislada de E2E.
  DTE_CREDENTIALS_KEY: process.env.E2E_DTE_CREDENTIALS_KEY || "e2e-dte-credentials-key-at-least-32-characters",
  DTE_MODE: "mock",
  EMAIL_PROVIDER: process.env.E2E_EMAIL_PROVIDER || "console",
  E2E_ISOLATED_DATABASE: "true",
  SHIPPING_PROVIDER: "fake",
  GUEST_CART_SECRET:
    process.env.E2E_GUEST_CART_SECRET ||
    process.env.GUEST_CART_SECRET ||
    "e2e-guest-cart-secret-at-least-32-characters-long",
  NEXTAUTH_URL: e2eBaseUrl,
  NEXT_PUBLIC_SITE_URL: process.env.E2E_SITE_URL || e2eBaseUrl,
  PAYMENT_PROVIDER: process.env.E2E_PAYMENT_PROVIDER || "mock",
  RESERVATION_CRON_SECRET:
    process.env.E2E_RESERVATION_CRON_SECRET || "e2e-reservation-cron-secret-at-least-32-characters-long",
  PLAYWRIGHT_BASE_URL: e2eBaseUrl,
  PLAYWRIGHT_PORT: e2ePort,
  // El bind a la IP cubre rewrites localizados: normalizarla a localhost
  // convertía el destino interno en externo y provocaba un bucle (#130).
  PLAYWRIGHT_WEB_SERVER_COMMAND: `npm run start -- --hostname 127.0.0.1 --port ${e2ePort}`,
  UPSTASH_REDIS_REST_TOKEN: process.env.E2E_UPSTASH_REDIS_REST_TOKEN || "",
  UPSTASH_REDIS_REST_URL: process.env.E2E_UPSTASH_REDIS_REST_URL || "",
};

if (demo) {
  for (const key of Object.keys(e2eEnv)) {
    if (key === "PAYMENT_PROVIDER" || key.startsWith("WOMPI_")) delete e2eEnv[key];
  }
  e2eEnv.DTE_MODE = "manual";
  // Configured shipping must still remain inactive in demo.
  e2eEnv.SHIPPING_PROVIDER = "boxful";
}

async function main() {
  let exitCode = 0;

  try {
    console.log(`Preparing isolated E2E database schema "${schemaName}"...`);
    run("npm", ["run", "db:migrate:deploy"], e2eEnv);
    run("npm", ["run", "db:seed"], e2eEnv);
    rmSync(".next", { force: true, recursive: true });
    run("npm", ["run", "build"], e2eEnv);

    if (demo) await verifyDemoProductionStartup(e2eEnv);
    const args = process.argv.slice(2).filter((arg) => arg !== "--demo");
    const playwrightArgs = demo && !args.length ? ["tests/e2e/demo.spec.ts"] : args;
    run("npx", ["playwright", "test", ...playwrightArgs], e2eEnv);
  } catch (error) {
    exitCode = error instanceof CommandError ? error.exitCode : 1;
    if (!(error instanceof CommandError)) {
      console.error(error);
    }
  } finally {
    try {
      await dropSchema(baseDatabaseUrlWithoutSchema, schemaName);
    } catch (error) {
      exitCode = exitCode || 1;
      console.error(`Failed to drop E2E database schema "${schemaName}".`);
      console.error(error);
    }
  }

  process.exit(exitCode);
}

function run(command: string, args: string[], env: NodeJS.ProcessEnv) {
  const result = spawnSync(command, args, {
    env,
    stdio: "inherit",
  });

  if (result.error) {
    throw result.error;
  }

  if (result.signal) {
    throw new CommandError(1);
  }

  if (result.status && result.status !== 0) {
    throw new CommandError(result.status);
  }
}

function buildSchemaName(schemaName: string | undefined) {
  const normalizedSchemaName = (schemaName || `e2e_${Date.now()}_${randomUUID().slice(0, 8)}`)
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^([^a-z_])/, "e2e_$1")
    .slice(0, 63)
    .replace(/_$/g, "");
  const safeSchemaName = normalizedSchemaName.startsWith("e2e_")
    ? normalizedSchemaName
    : `e2e_${normalizedSchemaName}`.slice(0, 63).replace(/_$/g, "");

  return safeSchemaName || `e2e_${randomUUID().slice(0, 8)}`;
}

function withSchema(databaseUrl: string, schema: string) {
  const url = new URL(databaseUrl);
  url.searchParams.set("schema", schema);
  return url.toString();
}

function withoutSchema(databaseUrl: string) {
  const url = new URL(databaseUrl);
  url.searchParams.delete("schema");
  return url.toString();
}

async function dropSchema(databaseUrl: string, schema: string) {
  const prisma = new PrismaClient({
    datasources: {
      db: {
        url: databaseUrl,
      },
    },
  });

  try {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${escapeIdentifier(schema)}" CASCADE`);
    console.log(`Dropped isolated E2E database schema "${schema}".`);
  } finally {
    await prisma.$disconnect();
  }
}

function escapeIdentifier(value: string) {
  return value.replace(/"/g, '""');
}

class CommandError extends Error {
  constructor(readonly exitCode: number) {
    super(`Command failed with exit code ${exitCode}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
