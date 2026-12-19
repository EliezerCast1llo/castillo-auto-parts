"use server";

import { assertAdminWriteEnabled } from "@/lib/demo-guards";
import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { revalidateStorefrontPath } from "@/lib/i18n/revalidate";
import { redirect } from "next/navigation";
import { writeAdminAuditLog } from "@/lib/admin-audit";
import { parseAdminPriceCents, slugifyProductValue } from "@/lib/admin-products";
import { requireAdminRole } from "@/lib/admin-auth";
import { formCheckbox, formString } from "@/lib/form-utils";
import { logError } from "@/lib/logger";
import { DEFAULT_LOCATION_CODE } from "@/lib/fulfillment";
import { db } from "@/lib/db";
import {
  revalidateStoreSettings,
  setStoreSetting,
  STORE_SETTINGS,
  type StoreSettingName,
} from "@/lib/store-settings";

export async function updatePickupSettings(formData: FormData) {
  await requireAdminRole("ADMIN");
  assertAdminWriteEnabled();

  const name = formString(formData, "name");
  const address = formString(formData, "address");
  const pickupHours = formString(formData, "pickupHours");
  const pickupInstructions = formString(formData, "pickupInstructions");
  const latitude = parseOptionalDecimal(formString(formData, "latitude"));
  const longitude = parseOptionalDecimal(formString(formData, "longitude"));

  if (!name || !address || latitude === "invalid" || longitude === "invalid") {
    redirect("/admin/settings?estado=invalid_pickup");
  }

  try {
    await db.$transaction(async (tx) => {
      const location = await tx.inventoryLocation.upsert({
        where: { code: DEFAULT_LOCATION_CODE },
        update: {
          address,
          isActive: true,
          isDefault: true,
          latitude,
          longitude,
          name,
          pickupHours: pickupHours || null,
          pickupInstructions: pickupInstructions || null,
        },
        create: {
          address,
          code: DEFAULT_LOCATION_CODE,
          isActive: true,
          isDefault: true,
          latitude,
          longitude,
          name,
          pickupHours: pickupHours || null,
          pickupInstructions: pickupInstructions || null,
        },
      });

      await writeAdminAuditLog(tx, {
        action: "settings.pickup.updated",
        entityId: location.id,
        entityLabel: location.code,
        entityType: "InventoryLocation",
        metadata: {
          address,
          latitude,
          longitude,
          name,
          pickupHours: pickupHours || null,
          pickupInstructions: pickupInstructions || null,
        },
      });
    });
  } catch (error) {
    handleSettingsError(error, "pickup");
  }

  revalidateFulfillmentPaths();
  redirect("/admin/settings?estado=pickup_updated");
}

export async function createDeliveryZone(formData: FormData) {
  await requireAdminRole("ADMIN");
  assertAdminWriteEnabled();

  const input = parseDeliveryZoneFormData(formData);
  if (!input) redirect("/admin/settings?estado=invalid_zone");

  try {
    await db.$transaction(async (tx) => {
      const zone = await tx.deliveryZone.create({
        data: input,
      });

      await writeAdminAuditLog(tx, {
        action: "delivery_zone.created",
        entityId: zone.id,
        entityLabel: zone.slug,
        entityType: "DeliveryZone",
        metadata: input,
      });
    });
  } catch (error) {
    handleSettingsError(error, "zone");
  }

  revalidateFulfillmentPaths();
  redirect("/admin/settings?estado=zone_created");
}

export async function updateDeliveryZone(formData: FormData) {
  await requireAdminRole("ADMIN");
  assertAdminWriteEnabled();

  const zoneId = formString(formData, "zoneId");
  const input = parseDeliveryZoneFormData(formData);
  if (!zoneId || !input) redirect("/admin/settings?estado=invalid_zone");

  try {
    await db.$transaction(async (tx) => {
      const previousZone = await tx.deliveryZone.findUnique({
        where: { id: zoneId },
        select: {
          city: true,
          department: true,
          feeCents: true,
          isActive: true,
          name: true,
          slug: true,
          sortOrder: true,
        },
      });
      const zone = await tx.deliveryZone.update({
        data: input,
        where: { id: zoneId },
      });

      await writeAdminAuditLog(tx, {
        action: "delivery_zone.updated",
        entityId: zone.id,
        entityLabel: zone.slug,
        entityType: "DeliveryZone",
        metadata: {
          next: input,
          previous: previousZone,
        },
      });
    });
  } catch (error) {
    handleSettingsError(error, "zone");
  }

  revalidateFulfillmentPaths();
  redirect("/admin/settings?estado=zone_updated");
}

function parseDeliveryZoneFormData(formData: FormData) {
  const name = formString(formData, "name");
  const city = formString(formData, "city");
  const department = formString(formData, "department");
  const feeCents = parseAdminPriceCents(formString(formData, "fee"));
  const sortOrder = parseInteger(formString(formData, "sortOrder"));
  const slug = slugifyProductValue(formString(formData, "slug") || name || city);

  if (!name || !city || !department || !slug || feeCents === null || sortOrder === null) {
    return null;
  }

  return {
    city,
    department,
    feeCents,
    isActive: formData.get("isActive") === "true",
    name,
    slug,
    sortOrder,
  };
}

function revalidateFulfillmentPaths() {
  revalidateStorefrontPath("/checkout");
  revalidatePath("/admin/settings");
}

const SETTINGS_ERROR_STATUS = {
  pickup: "pickup_error",
  store: "store_error",
  zone: "zone_error",
} as const;

function handleSettingsError(
  error: unknown,
  scope: keyof typeof SETTINGS_ERROR_STATUS,
): never {
  if (isPrismaUniqueError(error)) {
    redirect("/admin/settings?estado=duplicate");
  }

  logError({ context: "admin-settings-action" }, error);
  redirect(`/admin/settings?estado=${SETTINGS_ERROR_STATUS[scope]}`);
}

function isPrismaUniqueError(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

function parseOptionalDecimal(value: string) {
  if (!value) return null;
  if (!/^-?\d+(\.\d+)?$/.test(value)) return "invalid" as const;
  return Number(value);
}

function parseInteger(value: string) {
  if (!/^\d+$/.test(value)) return null;
  return Number(value);
}


export async function updateShippingPromotion(formData: FormData) {
  const actor = await requireAdminRole("ADMIN");
  assertAdminWriteEnabled();
  const minimumSubtotalCents = parseAdminPriceCents(formString(formData, "minimumSubtotal"));
  if (minimumSubtotalCents === null || !Number.isSafeInteger(minimumSubtotalCents) || minimumSubtotalCents > 2147483647) redirect("/admin/settings?estado=invalid_promotion");
  const data = { enabled: formData.get("enabled") === "true", minimumSubtotalCents };
  await db.$transaction(async (tx) => {
    const previous = await tx.shippingPromotion.findUnique({ where: { id: "national" } });
    await tx.shippingPromotion.upsert({ where: { id: "national" }, create: { id: "national", ...data }, update: data });
    await writeAdminAuditLog(tx, { action: "shipping_promotion.updated", adminUserId: actor.id, adminUserEmail: actor.email, entityId: "national", entityType: "ShippingPromotion", metadata: { previous: previous ? { enabled: previous.enabled, minimumSubtotalCents: previous.minimumSubtotalCents } : null, next: data } });
  });
  revalidateFulfillmentPaths();
  redirect("/admin/settings?estado=promotion_updated");
}

/**
 * Guarda los ajustes de la tienda.
 *
 * Un solo formulario para todo el registro: cada casilla manda su propia clave
 * y lo que no viene marcado se guarda apagado. Por eso el formulario tiene que
 * listar **todos** los ajustes, y por eso se recorre el registro en vez de leer
 * nombres sueltos — agregar un ajuste nuevo no requiere tocar esta función.
 */
export async function updateStoreSettings(formData: FormData) {
  await requireAdminRole("ADMIN");
  assertAdminWriteEnabled();

  const names = Object.keys(STORE_SETTINGS) as StoreSettingName[];
  const values = Object.fromEntries(
    names.map((name) => [name, formCheckbox(formData, name)]),
  ) as Record<StoreSettingName, boolean>;

  try {
    await db.$transaction(async (tx) => {
      for (const name of names) {
        await setStoreSetting(name, values[name], tx);
      }

      // En la misma transacción que el cambio: si la auditoría falla, el ajuste
      // no queda cambiado sin rastro de quién lo cambió.
      await writeAdminAuditLog(tx, {
        action: "settings.store.updated",
        entityId: "store-settings",
        entityLabel: "Ajustes de la tienda",
        entityType: "StoreSetting",
        metadata: values,
      });
    });
  } catch (error) {
    handleSettingsError(error, "store");
  }

  // Sin esto el cambio tarda hasta un minuto en verse: los ajustes se cachean
  // porque el cabezal del sitio los consulta en cada página.
  revalidateStoreSettings();
  revalidateFulfillmentPaths();
  redirect("/admin/settings?estado=store_updated");
}
