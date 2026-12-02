import { describe, expect, it } from "vitest";
import {
  buildOrderFiscalData,
  buildOrderNumber,
  calculateIncludedTaxCents,
  calculateOrderTaxCents,
  checkoutSchema,
  parseCheckoutFormData,
} from "./checkout";

describe("fiscal document at checkout", () => {
  const base = { fulfillmentMethod: "PICKUP", paymentMethod: "online_card", customerName: "María Pérez", customerEmail: "a@b.com", customerPhone: "77777777" };
  const taxpayer = {
    ...base, fiscalDocumentType: "03", fiscalName: "Taller El Rápido, S.A. de C.V.", fiscalNit: "0614-150390-102-3",
    fiscalNrc: "98765-4", fiscalActivityCode: "45201", fiscalDistrito: "06-22-17", fiscalAddress: "Boulevard de prueba #10",
  };
  const paths = (input: object) => {
    const parsed = checkoutSchema.safeParse(input);
    return parsed.success ? [] : parsed.error.issues.map((issue) => issue.path.join("."));
  };

  it("defaults to a Factura that asks the buyer for nothing", () => {
    const parsed = checkoutSchema.parse(base);
    expect(parsed.fiscalDocumentType).toBe("01");
    expect(buildOrderFiscalData(parsed)).toEqual({ requestedDocumentType: "01", receiverDocumentType: null, receiverDocument: null });
  });

  it("accepts an optional DUI or NIT on a Factura and rejects a malformed one", () => {
    expect(buildOrderFiscalData(checkoutSchema.parse({ ...base, fiscalIdentityKind: "13", fiscalIdentityNumber: "01234567-8" })))
      .toEqual({ requestedDocumentType: "01", receiverDocumentType: "13", receiverDocument: "012345678" });
    expect(paths({ ...base, fiscalIdentityKind: "13", fiscalIdentityNumber: "1234" })).toEqual(["fiscalIdentityNumber"]);
    expect(paths({ ...base, fiscalIdentityKind: "36", fiscalIdentityNumber: "012345678" })).toEqual(["fiscalIdentityNumber"]);
    expect(paths({ ...base, fiscalIdentityNumber: "012345678" })).toEqual(["fiscalIdentityNumber"]);
  });

  it("stores the full taxpayer with Hacienda's codes for a crédito fiscal", () => {
    expect(buildOrderFiscalData(checkoutSchema.parse(taxpayer))).toEqual({
      requestedDocumentType: "03", receiverName: "Taller El Rápido, S.A. de C.V.", receiverDocumentType: "36",
      receiverDocument: "06141503901023", receiverNrc: "987654", activityCode: "45201",
      activityDescription: "Reparación mecánica de vehículos automotores",
      departamento: "06", municipio: "22", distrito: "17", addressLine: "Boulevard de prueba #10",
    });
  });

  it("requires every taxpayer field for a crédito fiscal", () => {
    expect(paths({ ...base, fiscalDocumentType: "03" }).sort())
      .toEqual(["fiscalActivityCode", "fiscalAddress", "fiscalDistrito", "fiscalName", "fiscalNit", "fiscalNrc"]);
    expect(paths({ ...taxpayer, fiscalNit: "123" })).toEqual(["fiscalNit"]);
    expect(paths({ ...taxpayer, fiscalActivityCode: "00000" })).toEqual(["fiscalActivityCode"]);
    expect(paths({ ...taxpayer, fiscalDistrito: "06-99-17" })).toEqual(["fiscalDistrito"]);
    expect(paths({ ...base, fiscalDocumentType: "07" })).toEqual(["fiscalDocumentType"]);
  });

  it("drops the fields of the document type that was not chosen", () => {
    expect(buildOrderFiscalData(checkoutSchema.parse({ ...taxpayer, fiscalDocumentType: "01" })))
      .toEqual({ requestedDocumentType: "01", receiverDocumentType: null, receiverDocument: null });
  });

  it("reads the fiscal fields from the form", () => {
    const form = new FormData();
    for (const [key, value] of Object.entries({ ...taxpayer, latitude: "", longitude: "" })) form.set(key, value);
    const parsed = parseCheckoutFormData(form);
    expect(parsed.success && parsed.data.fiscalNit).toBe("0614-150390-102-3");
  });
});

describe("checkout helpers", () => {
  it("rejects the historical method in new checkouts", () => {
    expect(checkoutSchema.safeParse({ fulfillmentMethod: "LOCAL_DELIVERY", paymentMethod: "online_card", customerName: "Cliente", customerEmail: "a@b.com", customerPhone: "77777777" }).success).toBe(false);
  });

  it("calculates included IVA from total", () => {
    expect(calculateIncludedTaxCents(11300)).toBe(1300);
  });

  it("composes order IVA from line taxes and tax-included shipping", () => {
    const itemTaxCents = [
      calculateIncludedTaxCents(1195),
      calculateIncludedTaxCents(1195),
    ];

    expect(
      calculateOrderTaxCents({
        itemTaxCents,
        shippingCents: 200,
      }),
    ).toBe(297);
  });

  it("does not recalculate order IVA from the gross total", () => {
    const productACents = 1195;
    const productBCents = 1195;
    const shippingCents = 200;

    const composedTaxCents = calculateOrderTaxCents({
      itemTaxCents: [
        calculateIncludedTaxCents(productACents),
        calculateIncludedTaxCents(productBCents),
      ],
      shippingCents,
    });

    expect(composedTaxCents).toBe(297);
    expect(calculateIncludedTaxCents(productACents + productBCents + shippingCents)).toBe(298);
  });

  it("requires address fields for national shipping", () => {
    const parsed = checkoutSchema.safeParse({
      customerEmail: "cliente@example.com",
      customerName: "Cliente Demo",
      customerPhone: "7777-7777",
      fulfillmentMethod: "NATIONAL_SHIPPING",
      paymentMethod: "online_card",
    });

    expect(parsed.success).toBe(false);
  });

  it("requires a configured delivery zone for national shipping", () => {
    const parsed = checkoutSchema.safeParse({
      addressLine1: "Calle principal",
      customerEmail: "cliente@example.com",
      customerName: "Cliente Demo",
      customerPhone: "7777-7777",
      fulfillmentMethod: "NATIONAL_SHIPPING",
      paymentMethod: "online_card",
    });

    expect(parsed.success).toBe(false);
  });

  it("requires map coordinates for national shipping", () => {
    const parsed = checkoutSchema.safeParse({
      addressLine1: "Calle principal",
      customerEmail: "cliente@example.com",
      customerName: "Cliente Demo",
      customerPhone: "7777-7777",
      department: "La Libertad", city: "La Libertad Sur", landmark: "Frente al parque",
      fulfillmentMethod: "NATIONAL_SHIPPING",
      paymentMethod: "online_card",
    });

    expect(parsed.success).toBe(false);
  });

  it("accepts national shipping with address, delivery zone and map coordinates", () => {
    const parsed = checkoutSchema.safeParse({
      addressLine1: "Calle principal",
      customerEmail: "cliente@example.com",
      customerName: "Cliente Demo",
      customerPhone: "7777-7777",
      department: "La Libertad", city: "La Libertad Sur", landmark: "Frente al parque",
      fulfillmentMethod: "NATIONAL_SHIPPING",
      latitude: "13.676900",
      longitude: "-89.279700",
      paymentMethod: "online_card",
    });

    expect(parsed.success).toBe(true);
  });

  it("allows pickup without delivery address fields", () => {
    const parsed = checkoutSchema.safeParse({
      customerEmail: "cliente@example.com",
      customerName: "Cliente Demo",
      customerPhone: "7777-7777",
      fulfillmentMethod: "PICKUP",
      paymentMethod: "online_card",
    });

    expect(parsed.success).toBe(true);
  });

  it("rejects unbounded checkout text fields", () => {
    const parsed = checkoutSchema.safeParse({
      customerEmail: "cliente@example.com",
      customerName: "Cliente Demo",
      customerPhone: "7777-7777",
      deliveryNotes: "x".repeat(501),
      fulfillmentMethod: "PICKUP",
      paymentMethod: "online_card",
    });

    expect(parsed.success).toBe(false);
  });

  it("parses absent pickup address fields as optional values", () => {
    const formData = new FormData();
    formData.set("customerEmail", "cliente@example.com");
    formData.set("customerName", "Cliente Demo");
    formData.set("customerPhone", "7777-7777");
    formData.set("fulfillmentMethod", "PICKUP");
    formData.set("paymentMethod", "online_card");

    const parsed = parseCheckoutFormData(formData);

    expect(parsed.success).toBe(true);
  });

  it("builds deterministic order numbers", () => {
    expect(buildOrderNumber(new Date("2026-05-19T12:00:00Z"), "ABC123")).toBe(
      "CAP-20260519-ABC123",
    );
  });
});
