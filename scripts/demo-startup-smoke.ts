import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

/** Exercise real production startup, without the isolated-E2E validation exemption.
 * These synthetic provider settings are never used: this check only reads the catalog.
 * Browser tests use the disposable E2E schema and in-process test providers separately.
 */
export async function verifyDemoProductionStartup(e2eEnv: NodeJS.ProcessEnv) {
  const port = Number(e2eEnv.PLAYWRIGHT_PORT || 3100) + 1;
  const env: NodeJS.ProcessEnv = {
    ...e2eEnv,
    NODE_ENV: "production", SITE_MODE: "demo", DTE_MODE: "manual",
    E2E_ISOLATED_DATABASE: "", ALLOW_MOCK_PAYMENT_IN_E2E: "", ALLOW_IN_MEMORY_RATE_LIMIT: "",
    NEXT_PUBLIC_SITE_URL: "https://demo.example.com", NEXTAUTH_URL: "https://demo.example.com",
    EMAIL_PROVIDER: "resend", EMAIL_FROM: "Demo <demo@example.com>", RESEND_API_KEY: "fixture-unused-key",
    UPSTASH_REDIS_REST_URL: "https://unused.example.com", UPSTASH_REDIS_REST_TOKEN: "fixture-unused-token",
  };
  for (const key of Object.keys(env)) {
    if (key === "PAYMENT_PROVIDER" || key.startsWith("WOMPI_")) delete env[key];
  }
  const cases = [
    { name: "demo without Wompi", changes: {}, error: "" },
    ...["DATABASE_URL", "GUEST_CART_SECRET", "UPSTASH_REDIS_REST_URL"].map((key) => ({ name: `demo without ${key}`, changes: { [key]: "" }, error: key })),
    { name: "normal store without Wompi", changes: { SITE_MODE: "" }, error: "PAYMENT_PROVIDER" },
  ];
  for (const entry of cases) {
    const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], {
      env: { ...env, ...entry.changes }, stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    server.stdout.on("data", (data: Buffer) => { output += data.toString(); });
    server.stderr.on("data", (data: Buffer) => { output += data.toString(); });
    const exited = once(server, "exit");
    try {
      const deadline = Date.now() + 30_000;
      if (entry.error) {
        while (server.exitCode === null && Date.now() < deadline) await delay(100);
        assert.equal(server.exitCode, 1, `${entry.name}: server must terminate`);
        assert.ok(output.includes(entry.error), `${entry.name}: missing variable name in error`);
      } else {
        let ready = false;
        while (Date.now() < deadline && server.exitCode === null) {
          try {
            const response = await fetch(`http://127.0.0.1:${port}/es/catalog`, { signal: AbortSignal.timeout(2000) });
            const body = await response.text();
            if (response.status === 200 && body.includes("Catálogo de repuestos")) { ready = true; break; }
          } catch { /* Wait for the listener. */ }
          await delay(100);
        }
        assert.ok(ready, "Production demo must serve /es/catalog without payment configuration");
      }
      console.log(`Production startup passed: ${entry.name}`);
    } finally {
      if (server.exitCode === null) server.kill("SIGTERM");
      await exited;
    }
  }
}
