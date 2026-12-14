import { describe, expect, it } from "vitest";
import { actividadEconomica } from "./catalogs/actividades-economicas";
import {
  fiscalCorrectionGate,
  storedDocumentType,
  validateFiscalCorrection,
  type FiscalCorrectionInput,
} from "./fiscal-correction";

const ccf: FiscalCorrectionInput = {
  receiverName: "Taller QA",
  receiverDocument: "0614-010126-101-0",
  receiverNrc: "12345678",
  activityCode: "45301",
  distrito: "06-23-14",
  addressLine: "Calle de prueba 1",
  phone: "",
  email: "",
};

const paid = { mode: "mock" as const, orderPaid: true, liveSale: null };
const rejected = { id: "sale-1", status: "REJECTED", supersededAt: null };

function ccfData(patch: FiscalCorrectionInput = {}) {
  const parsed = validateFiscalCorrection("03", { ...ccf, ...patch });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.fieldErrors));
  return parsed.data;
}

describe("validateFiscalCorrection", () => {
  it("accepts a 14-digit and a 9-digit NIT and stores the catalog text", () => {
    expect(ccfData().receiverDocument).toBe("06140101261010");
    expect(ccfData({ receiverDocument: "123456789" }).receiverDocument).toBe("123456789");
    const activity = actividadEconomica("45301");
    expect(ccfData()).toMatchObject({
      receiverDocumentType: "36",
      receiverNrc: "12345678",
      activityCode: "45301",
      activityDescription: activity?.descripcion,
      departamento: "06",
      municipio: "23",
      distrito: "14",
    });
    expect(ccfData({ receiverDocumentType: "13" }).receiverDocumentType).toBe("36");
  });

  it("rejects a NIT of any other length", () => {
    for (const receiverDocument of ["12345678", "1234567890", "123456789012345"]) {
      const parsed = validateFiscalCorrection("03", { ...ccf, receiverDocument });
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.fieldErrors.receiverDocument).toMatch(/NIT/);
    }
  });

  it("accepts an NRC of 2 or 8 digits and rejects 1 or 9", () => {
    expect(ccfData({ receiverNrc: "12" }).receiverNrc).toBe("12");
    expect(ccfData({ receiverNrc: "12-345678" }).receiverNrc).toBe("12345678");
    for (const receiverNrc of ["1", "123456789"]) {
      const parsed = validateFiscalCorrection("03", { ...ccf, receiverNrc });
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.fieldErrors.receiverNrc).toMatch(/NRC/);
    }
  });

  it("rejects an activity outside CAT-019 and a district that does not exist", () => {
    const activity = validateFiscalCorrection("03", { ...ccf, activityCode: "00000" });
    expect(activity.ok).toBe(false);
    if (!activity.ok) expect(activity.fieldErrors.activityCode).toMatch(/catálogo/);

    const district = validateFiscalCorrection("03", { ...ccf, distrito: "99-99-99" });
    expect(district.ok).toBe(false);
    if (!district.ok) expect(district.fieldErrors.distrito).toMatch(/catálogo/);
  });

  it("rejects an empty address or one longer than 200, and a name longer than 250", () => {
    const empty = validateFiscalCorrection("03", { ...ccf, addressLine: "   " });
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.fieldErrors.addressLine).toMatch(/dirección/);

    const longAddress = validateFiscalCorrection("03", { ...ccf, addressLine: "a".repeat(201) });
    expect(longAddress.ok).toBe(false);
    if (!longAddress.ok) expect(longAddress.fieldErrors.addressLine).toMatch(/200/);

    expect(ccfData({ addressLine: "A", receiverName: "A" })).toMatchObject({ addressLine: "A", receiverName: "A" });

    const longName = validateFiscalCorrection("03", { ...ccf, receiverName: "a".repeat(251) });
    expect(longName.ok).toBe(false);
    if (!longName.ok) expect(longName.fieldErrors.receiverName).toMatch(/250/);
    expect(ccfData({ receiverName: "a".repeat(250) }).receiverName).toHaveLength(250);
  });

  it("rejects a Factura document without its type and keeps taxpayer fields empty", () => {
    const parsed = validateFiscalCorrection("01", { receiverDocument: "123456789" });
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.fieldErrors.receiverDocumentType).toMatch(/tipo/);

    const dui = validateFiscalCorrection("01", { receiverDocumentType: "13", receiverDocument: "12345678-9", activityCode: "45301", receiverNrc: "12345678" });
    expect(dui.ok).toBe(true);
    if (dui.ok) {
      expect(dui.data).toMatchObject({
        receiverDocumentType: "13",
        receiverDocument: "123456789",
        receiverNrc: null,
        activityCode: null,
        activityDescription: null,
      });
    }
    expect(validateFiscalCorrection("01", { receiverDocumentType: "36", receiverDocument: "06140101261010" }).ok).toBe(true);

    const short = validateFiscalCorrection("01", { receiverDocumentType: "13", receiverDocument: "12345678" });
    expect(short.ok).toBe(false);
    if (!short.ok) expect(short.fieldErrors.receiverDocument).toMatch(/documento/);

    const longName = validateFiscalCorrection("01", { receiverName: "a".repeat(251) });
    expect(longName.ok).toBe(false);
  });

  it("rejects a phone or email that the document would drop, and allows them blank", () => {
    const phone = validateFiscalCorrection("03", { ...ccf, phone: "1234567" });
    expect(phone.ok).toBe(false);
    if (!phone.ok) expect(phone.fieldErrors.phone).toMatch(/teléfono/);
    expect(ccfData({ phone: "2222-3333", email: "taller@example.com" })).toMatchObject({ phone: "22223333", email: "taller@example.com" });

    const email = validateFiscalCorrection("03", { ...ccf, email: "no-es-correo" });
    expect(email.ok).toBe(false);
    if (!email.ok) expect(email.fieldErrors.email).toMatch(/correo/);

    expect(validateFiscalCorrection("03", { ...ccf, email: "a@b.c" }).ok).toBe(true);
    const shortFacturaEmail = validateFiscalCorrection("01", { email: "a@b.c" });
    expect(shortFacturaEmail.ok).toBe(false);
    if (!shortFacturaEmail.ok) expect(shortFacturaEmail.fieldErrors.email).toMatch(/6 y 100/);
    expect(validateFiscalCorrection("01", { email: "ana@example.com" }).ok).toBe(true);
  });
});

describe("fiscalCorrectionGate", () => {
  it("allows a live rejection and a paid order with no sale", () => {
    expect(fiscalCorrectionGate({ ...paid, liveSale: rejected })).toEqual({ ok: true, kind: "rejected", rejectedInvoiceId: "sale-1" });
    expect(fiscalCorrectionGate(paid)).toEqual({ ok: true, kind: "pending", rejectedInvoiceId: null });
    expect(fiscalCorrectionGate({ ...paid, liveSale: { ...rejected, supersededAt: new Date() } })).toEqual({
      ok: true, kind: "pending", rejectedInvoiceId: null,
    });
  });

  it("denies a sealed, in-flight or contingency sale, an unpaid order, and manual mode", () => {
    for (const status of ["ISSUED", "ISSUED_WITH_OBSERVATIONS", "VOID_PENDING", "VOIDED"]) {
      expect(fiscalCorrectionGate({ ...paid, liveSale: { id: "s", status, supersededAt: null } })).toMatchObject({ ok: false, code: "sealed" });
    }
    for (const status of ["DRAFT", "SIGNING", "TRANSMITTING"]) {
      expect(fiscalCorrectionGate({ ...paid, liveSale: { id: "s", status, supersededAt: null } })).toMatchObject({ ok: false, code: "in_flight" });
    }
    for (const status of ["CONTINGENCY_PENDING", "CONTINGENCY_NOTIFIED"]) {
      expect(fiscalCorrectionGate({ ...paid, liveSale: { id: "s", status, supersededAt: null } })).toMatchObject({ ok: false, code: "contingency" });
    }
    expect(fiscalCorrectionGate({ mode: "mock", orderPaid: false, liveSale: null })).toMatchObject({ ok: false, code: "not_paid" });
    expect(fiscalCorrectionGate({ mode: "manual", orderPaid: true, liveSale: rejected })).toMatchObject({ ok: false, code: "manual_mode" });
  });
});

describe("storedDocumentType", () => {
  it("keeps Factura as the default and refuses any other type", () => {
    expect(storedDocumentType(null)).toBe("01");
    expect(storedDocumentType("01")).toBe("01");
    expect(storedDocumentType("03")).toBe("03");
    expect(storedDocumentType("05")).toBeNull();
  });
});
