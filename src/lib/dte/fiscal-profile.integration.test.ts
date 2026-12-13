import { execFileSync } from "node:child_process";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../db";
import { unsealDteCertificate } from "./certificate";
import { unsealDteCredentials } from "./credentials";
import { testCertificate } from "./test-helpers";
import { FiscalProfileError, dateToSvLocal, fiscalProfileFormValues, parseFiscalProfile, saveFiscalProfile, svLocalToDate } from "./fiscal-profile";

const f = vi.hoisted(() => {
  const schema = `e2e_dte_profile_${crypto.randomUUID().replaceAll("-", "")}`;
  const url = new URL(process.env.DATABASE_URL || "postgresql://localhost/unused");
  url.searchParams.set("schema", schema);
  return { schema, url: url.toString() };
});
vi.mock("../db", async () => {
  const { PrismaClient } = await import("@prisma/client");
  return { db: new PrismaClient({ datasources: { db: { url: f.url } } }) };
});

const form = (overrides: Record<string, string> = {}) => ({
  legalName: " Castillo Comercio y Tecnología, S.A.S. de C.V. ", tradeName: "Castillo Auto Parts", nit: "0614-010126-101-0", nrc: "123456-7",
  activityCode: "45301", distrito: "06-23-14", addressLine: "Calle de prueba #1", phone: "2222-3333", email: "facturacion@example.com",
  establishmentCode: "m001", pointOfSaleCode: "P001", environment: "test", issueOrdersPaidFrom: "2026-12-15T08:30", certificateExpiresAt: "2028-12-01",
  eventResponsibleName: "Ana Castillo", eventResponsibleDocType: "13", eventResponsibleDocNumber: "04567890-1",
  apiPassword: "Contrasena-Api-01!", certPassword: " clave con espacios ", ...overrides,
});
const parsed = (overrides: Record<string, string> = {}) => {
  const result = parseFiscalProfile(form(overrides));
  if (!result.ok) throw new Error(`invalid ${result.field}`);
  return result.data;
};
const save = (overrides: Record<string, string> = {}, certificate: string | null = null) =>
  db.$transaction((tx) => saveFiscalProfile(tx, parsed(overrides), certificate));

describe("parseFiscalProfile", () => {
  it("normalises what Hacienda wants as digits or codes", () => {
    expect(parsed()).toMatchObject({
      legalName: "Castillo Comercio y Tecnología, S.A.S. de C.V.", nit: "06140101261010", nrc: "1234567", phone: "22223333", establishmentCode: "M001",
      // Las contrasenas no se recortan.
      certPassword: " clave con espacios ",
    });
    expect(parsed({ tradeName: " ", eventResponsibleName: "", eventResponsibleDocType: "", eventResponsibleDocNumber: "" }))
      .toMatchObject({ tradeName: null, eventResponsibleName: null, eventResponsibleDocNumber: null });
  });

  it.each([
    ["nit", { nit: "1234" }],
    ["nrc", { nrc: "1" }],
    ["activityCode", { activityCode: "00000" }],
    ["distrito", { distrito: "99-99-99" }],
    ["email", { email: "sin-arroba" }],
    ["establishmentCode", { establishmentCode: "X1" }],
    ["environment", { environment: "staging" }],
    ["issueOrdersPaidFrom", { issueOrdersPaidFrom: "mañana" }],
    ["apiPassword", { apiPassword: "corta" }],
    ["eventResponsibleDocType", { eventResponsibleDocType: "99" }],
    // El responsable va completo o no va.
    ["eventResponsibleName", { eventResponsibleDocNumber: "" }],
  ])("points at %s when it is wrong", (field, overrides) => {
    expect(parseFiscalProfile(form(overrides))).toEqual({ ok: false, field });
  });

  it("reads and writes dates in El Salvador time", () => {
    expect(svLocalToDate("2026-12-15T08:30").toISOString()).toBe("2026-12-15T14:30:00.000Z");
    expect(dateToSvLocal(new Date("2026-12-15T14:30:00.000Z"))).toBe("2026-12-15T08:30");
  });
});

describe.skipIf(!process.env.DATABASE_URL)("saveFiscalProfile", () => {
  beforeAll(() => {
    execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
      env: { ...process.env, DATABASE_URL: f.url, DIRECT_DATABASE_URL: f.url }, stdio: "pipe",
    });
  }, 60_000);
  beforeEach(async () => {
    vi.stubEnv("DTE_CREDENTIALS_KEY", "test-only-dte-credentials-key-32-chars");
    await db.fiscalProfile.deleteMany();
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${f.schema}" CASCADE`);
    await db.$disconnect();
  });

  it("creates the profile with catalog data resolved and credentials sealed", async () => {
    const result = await save();
    expect(result).toMatchObject({ created: true, credentialsChanged: true, environmentChanged: false });
    const profile = await db.fiscalProfile.findUniqueOrThrow({ where: { id: "default" } });
    expect(profile).toMatchObject({
      nit: "06140101261010", activityCode: "45301", departamento: "06", municipio: "23", distrito: "14", environment: "test",
      credentialRevision: 1, eventResponsibleName: "Ana Castillo", eventResponsibleDocType: "13",
    });
    expect(profile.activityDescription.length).toBeGreaterThan(5);
    expect(profile.issueOrdersPaidFrom?.toISOString()).toBe("2026-12-15T14:30:00.000Z");
    expect(profile.encryptedCredentials).not.toContain("Contrasena-Api-01!");
    expect(unsealDteCredentials(profile.encryptedCredentials)).toEqual({ apiPassword: "Contrasena-Api-01!", certPassword: " clave con espacios " });
    // El formulario recibe todo menos los secretos.
    const values = fiscalProfileFormValues(profile);
    expect(values).toMatchObject({ distrito: "06-23-14", issueOrdersPaidFrom: "2026-12-15T08:30", certificateExpiresAt: "2028-12-01", hasCredentials: true });
    expect(JSON.stringify(values)).not.toMatch(/Contrasena|clave con/);
  });

  it("needs both passwords the first time", async () => {
    await expect(save({ certPassword: "" })).rejects.toBeInstanceOf(FiscalProfileError);
    expect(await db.fiscalProfile.count()).toBe(0);
    // Sin contrasenas se puede ir llenando el perfil; simplemente aun no puede emitir.
    await expect(save({ apiPassword: "", certPassword: "" })).resolves.toMatchObject({ created: true, credentialsChanged: false });
    expect(fiscalProfileFormValues(await db.fiscalProfile.findUnique({ where: { id: "default" } })).hasCredentials).toBe(false);
  });

  it("keeps a password left blank and bumps the revision only when one changes", async () => {
    await save();
    await expect(save({ apiPassword: "", certPassword: "", legalName: "Otra razón social", issueOrdersPaidFrom: "" }))
      .resolves.toMatchObject({ created: false, credentialsChanged: false, environmentChanged: false });
    let profile = await db.fiscalProfile.findUniqueOrThrow({ where: { id: "default" } });
    expect(profile).toMatchObject({ legalName: "Otra razón social", environment: "test", credentialRevision: 1, issueOrdersPaidFrom: null });
    expect(unsealDteCredentials(profile.encryptedCredentials).apiPassword).toBe("Contrasena-Api-01!");

    await save({ apiPassword: "Nueva-Contrasena-02!", certPassword: "" });
    profile = await db.fiscalProfile.findUniqueOrThrow({ where: { id: "default" } });
    expect(profile.credentialRevision).toBe(2);
    expect(unsealDteCredentials(profile.encryptedCredentials)).toEqual({ apiPassword: "Nueva-Contrasena-02!", certPassword: " clave con espacios " });
  });

  it("asks again for every credential when the environment changes", async () => {
    const cert = testCertificate("06140101261010", " clave con espacios ");
    await save({}, cert.xml);
    await expect(save({ environment: "production", apiPassword: "", certPassword: "" })).rejects.toMatchObject({ code: "environment_credentials" });
    await expect(save({ environment: "production" })).rejects.toMatchObject({ code: "environment_credentials" });
    const production = testCertificate("06140101261010", "Clave-Produccion-1");
    await expect(save({ environment: "production", apiPassword: "Produccion-Api-01!", certPassword: "Clave-Produccion-1" }, production.xml))
      .resolves.toMatchObject({ environmentChanged: true, credentialsChanged: true, certificateChanged: true });
    const profile = await db.fiscalProfile.findUniqueOrThrow({ where: { id: "default" } });
    expect(profile).toMatchObject({ environment: "production", credentialRevision: 2 });
    expect(unsealDteCertificate(profile.encryptedCertificate!)).toBe(production.xml);
  });

  it("stores the signing certificate sealed, only for the issuer's NIT and its own password", async () => {
    const cert = testCertificate("06140101261010", " clave con espacios ");
    await expect(save({}, "<CertificadoMH/>")).rejects.toMatchObject({ code: "certificate_invalid" });
    await expect(save({}, testCertificate("06140101261029", " clave con espacios ").xml)).rejects.toMatchObject({ code: "certificate_nit" });
    await expect(save({}, testCertificate("06140101261010", "otra").xml)).rejects.toMatchObject({ code: "certificate_password" });
    expect(await db.fiscalProfile.count()).toBe(0);

    await expect(save({}, cert.xml)).resolves.toMatchObject({ certificateChanged: true });
    const profile = await db.fiscalProfile.findUniqueOrThrow({ where: { id: "default" } });
    expect(profile.encryptedCertificate).not.toContain("CertificadoMH");
    expect(unsealDteCertificate(profile.encryptedCertificate!)).toBe(cert.xml);
    expect(fiscalProfileFormValues(profile)).toMatchObject({ hasCertificate: true, authRejectedAt: null });
    expect(JSON.stringify(fiscalProfileFormValues(profile))).not.toMatch(/CertificadoMH|encodied/);

    // Sin archivo se conserva; una contrasena nueva tiene que abrir el certificado guardado.
    await expect(save({ apiPassword: "", certPassword: "" })).resolves.toMatchObject({ certificateChanged: false });
    await expect(save({ apiPassword: "", certPassword: "otra" })).rejects.toMatchObject({ code: "certificate_password" });
  });

  it("tells the screen when Hacienda rejected the current credentials", async () => {
    await save();
    const rejectedAt = new Date("2026-12-11T15:00:00Z");
    await db.fiscalProfile.update({ where: { id: "default" }, data: { authRejectedRevision: 1, authRejectedAt: rejectedAt } });
    expect(fiscalProfileFormValues(await db.fiscalProfile.findUnique({ where: { id: "default" } })).authRejectedAt).toEqual(rejectedAt);
    await save({ apiPassword: "Nueva-Contrasena-02!", certPassword: "" });
    expect(fiscalProfileFormValues(await db.fiscalProfile.findUnique({ where: { id: "default" } })).authRejectedAt).toBeNull();
  });
});
