import { randomBytes } from "node:crypto";
import { z } from "zod";
import { isNationalAddress, isNationalCoordinate } from "@/data/el-salvador";
import { actividadEconomica } from "@/lib/dte/catalogs/actividades-economicas";
import { distritoByKey } from "@/lib/dte/catalogs/distritos";

/** Documento fiscal que pide el cliente: "01" Factura (consumidor final) o "03" Credito Fiscal. */
export const fiscalDocumentTypes = ["01", "03"] as const;
/** CAT-022: lo que un consumidor final puede declarar, si quiere, en su Factura. */
export const fiscalIdentityKinds = ["13", "36"] as const;
const onlyDigits = (value: string | undefined) => (value ?? "").replace(/\D/g, "");

export const fulfillmentMethods = ["PICKUP", "NATIONAL_SHIPPING"] as const;

export type FulfillmentMethod = (typeof fulfillmentMethods)[number];

export const checkoutSchema = z
  .object({
    addressLine1: optionalLimitedString(160),
    addressLine2: optionalLimitedString(120),
    landmark: optionalLimitedString(200),
    shippingOption: optionalLimitedString(300),
    shippingQuoteToken: optionalLimitedString(100_000),
    shippingCityId: optionalLimitedString(120),
    city: optionalLimitedString(80),
    customerEmail: z.string().trim().email("Ingresa un email válido.").max(254, "El email es demasiado largo."),
    customerName: z
      .string()
      .trim()
      .min(2, "Ingresa el nombre completo.")
      .max(120, "El nombre es demasiado largo."),
    customerPhone: z
      .string()
      .trim()
      .min(8, "Ingresa un teléfono válido.")
      .max(32, "El teléfono es demasiado largo."),
    deliveryNotes: optionalLimitedString(500),
    deliveryZoneSlug: optionalLimitedString(80),
    department: optionalLimitedString(80),
    formattedAddress: optionalLimitedString(260),
    fulfillmentMethod: z.enum(fulfillmentMethods),
    latitude: optionalCoordinate(-90, 90, "latitud"),
    longitude: optionalCoordinate(-180, 180, "longitud"),
    paymentMethod: z.literal("online_card"),
    placeId: optionalLimitedString(160),
    fiscalDocumentType: z.enum(fiscalDocumentTypes).default("01"),
    fiscalIdentityKind: z.enum(fiscalIdentityKinds).optional(),
    fiscalIdentityNumber: optionalLimitedString(20),
    fiscalName: optionalLimitedString(250),
    fiscalNit: optionalLimitedString(20),
    fiscalNrc: optionalLimitedString(12),
    fiscalActivityCode: optionalLimitedString(6),
    fiscalDistrito: optionalLimitedString(12),
    fiscalAddress: optionalLimitedString(200),
  })
  .superRefine((data, context) => {
    const issue = (path: string, message: string) => context.addIssue({ code: z.ZodIssueCode.custom, message, path: [path] });
    if (data.fiscalDocumentType === "03") {
      // Credito fiscal: el receptor es un contribuyente y Hacienda exige identificarlo completo.
      if ((data.fiscalName ?? "").length < 2) issue("fiscalName", "Ingresa el nombre o razón social.");
      if (![9, 14].includes(onlyDigits(data.fiscalNit).length)) issue("fiscalNit", "Ingresa un NIT de 14 dígitos (o DUI de 9).");
      const nrc = onlyDigits(data.fiscalNrc).length;
      if (nrc < 2 || nrc > 8) issue("fiscalNrc", "Ingresa un NRC válido.");
      if (!actividadEconomica(data.fiscalActivityCode ?? "")) issue("fiscalActivityCode", "Selecciona la actividad económica.");
      if (!distritoByKey(data.fiscalDistrito ?? "")) issue("fiscalDistrito", "Selecciona el distrito del domicilio fiscal.");
      if ((data.fiscalAddress ?? "").length < 5) issue("fiscalAddress", "Ingresa la dirección fiscal.");
    } else if (data.fiscalIdentityNumber) {
      // Factura: el documento es opcional (la ley prohibe exigirlo bajo USD 25,000),
      // pero si viene debe ser valido.
      const expected = data.fiscalIdentityKind === "13" ? 9 : data.fiscalIdentityKind === "36" ? 14 : 0;
      if (!expected || onlyDigits(data.fiscalIdentityNumber).length !== expected) {
        issue("fiscalIdentityNumber", "Revisa el número de documento.");
      }
    }

    if (data.fulfillmentMethod !== "NATIONAL_SHIPPING") return;

    if (!data.addressLine1) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Ingresa una dirección de entrega.",
        path: ["addressLine1"],
      });
    }

    if (!isNationalAddress(data.department, data.city)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Selecciona un departamento y municipio válidos.",
        path: ["city"],
      });
    }

    if (!data.landmark) context.addIssue({ code: z.ZodIssueCode.custom, message: "Ingresa un punto de referencia.", path: ["landmark"] });

    if (!isNationalCoordinate(data.latitude, data.longitude)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Selecciona la ubicación exacta en el mapa.",
        path: ["latitude"],
      });
    }
  });

export type CheckoutInput = z.infer<typeof checkoutSchema>;

export function parseCheckoutFormData(formData: FormData) {
  return checkoutSchema.safeParse({
    addressLine1: optionalFormString(formData, "addressLine1"),
    addressLine2: optionalFormString(formData, "addressLine2"),
    landmark: optionalFormString(formData, "landmark"),
    shippingOption: optionalFormString(formData, "shippingOption"),
    shippingQuoteToken: optionalFormString(formData, "shippingQuoteToken"),
    shippingCityId: optionalFormString(formData, "shippingCityId"),
    city: optionalFormString(formData, "city"),
    customerEmail: formString(formData, "customerEmail"),
    customerName: formString(formData, "customerName"),
    customerPhone: formString(formData, "customerPhone"),
    deliveryNotes: optionalFormString(formData, "deliveryNotes"),
    deliveryZoneSlug: optionalFormString(formData, "deliveryZoneSlug"),
    department: optionalFormString(formData, "department"),
    formattedAddress: optionalFormString(formData, "formattedAddress"),
    fulfillmentMethod: formString(formData, "fulfillmentMethod"),
    latitude: formString(formData, "latitude"),
    longitude: formString(formData, "longitude"),
    paymentMethod: formString(formData, "paymentMethod"),
    placeId: optionalFormString(formData, "placeId"),
    fiscalDocumentType: optionalFormString(formData, "fiscalDocumentType"),
    fiscalIdentityKind: optionalFormString(formData, "fiscalIdentityKind"),
    fiscalIdentityNumber: optionalFormString(formData, "fiscalIdentityNumber"),
    fiscalName: optionalFormString(formData, "fiscalName"),
    fiscalNit: optionalFormString(formData, "fiscalNit"),
    fiscalNrc: optionalFormString(formData, "fiscalNrc"),
    fiscalActivityCode: optionalFormString(formData, "fiscalActivityCode"),
    fiscalDistrito: optionalFormString(formData, "fiscalDistrito"),
    fiscalAddress: optionalFormString(formData, "fiscalAddress"),
  });
}

/**
 * Lo que se guarda en `OrderFiscalData`: una foto de lo que el cliente pidio y declaro.
 * De una Factura solo queda el documento opcional; de un credito fiscal, el contribuyente
 * completo. Los campos del otro tipo se descartan aunque hayan viajado en el formulario.
 */
export function buildOrderFiscalData(input: CheckoutInput) {
  if (input.fiscalDocumentType === "03") {
    const distrito = distritoByKey(input.fiscalDistrito ?? "");
    const activity = actividadEconomica(input.fiscalActivityCode ?? "");
    if (!distrito || !activity) throw new Error("Fiscal data was not validated");
    return {
      requestedDocumentType: "03",
      receiverName: input.fiscalName!,
      receiverDocumentType: "36",
      receiverDocument: onlyDigits(input.fiscalNit),
      receiverNrc: onlyDigits(input.fiscalNrc),
      activityCode: activity.codigo,
      activityDescription: activity.descripcion,
      departamento: distrito.departamento,
      municipio: distrito.municipio,
      distrito: distrito.distrito,
      addressLine: input.fiscalAddress!,
    };
  }
  const number = onlyDigits(input.fiscalIdentityNumber);
  return {
    requestedDocumentType: "01",
    receiverDocumentType: number ? input.fiscalIdentityKind ?? null : null,
    receiverDocument: number || null,
  };
}

export function calculateIncludedTaxCents(totalCents: number) {
  return Math.round((totalCents * 13) / 113);
}

export function calculateOrderTaxCents({
  itemTaxCents,
  shippingCents,
}: {
  itemTaxCents: number[];
  shippingCents: number;
}) {
  const itemsTaxCents = itemTaxCents.reduce((total, taxCents) => total + taxCents, 0);

  // Regla fiscal provisional del MVP: productos y envio son precios finales
  // al consumidor con IVA incluido. T-040 debe ratificarla antes de emitir DTE.
  return itemsTaxCents + calculateIncludedTaxCents(shippingCents);
}

export function buildOrderNumber(date = new Date(), suffix = randomOrderSuffix()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return `CAP-${year}${month}${day}-${suffix}`;
}

export function getFulfillmentLabel(method: FulfillmentMethod) {
  return method === "PICKUP" ? "Retiro en bodega" : "Envío nacional";
}

export function buildFormattedAddress(input: CheckoutInput) {
  if (input.formattedAddress) return input.formattedAddress;

  const parts = [
    input.addressLine1,
    input.addressLine2,
    input.city,
    input.department,
    "El Salvador",
  ].filter(Boolean);

  return parts.join(", ");
}

function formString(formData: FormData, key: string) {
  const value = formData.get(key);
  return typeof value === "string" ? value : "";
}

function optionalFormString(formData: FormData, key: string) {
  const value = formString(formData, key).trim();
  return value || undefined;
}

function optionalLimitedString(maxLength: number) {
  return z.string().trim().max(maxLength, `Máximo ${maxLength} caracteres.`).optional();
}

function optionalCoordinate(min: number, max: number, label: string) {
  return z.preprocess((value) => {
    if (typeof value === "string") {
      const trimmedValue = value.trim();
      return trimmedValue ? Number(trimmedValue) : undefined;
    }

    return value;
  }, z.number({ invalid_type_error: `Ingresa una ${label} válida.` }).min(min).max(max).optional());
}

function randomOrderSuffix() {
  // 3 bytes → 6 chars hex → 16 millones de combinaciones, criptográficamente seguro.
  // Math.random() era predecible y podía generar colisiones bajo carga.
  return randomBytes(3).toString("hex").toUpperCase();
}
