"use server";

import { assertAdminWriteEnabled } from "@/lib/demo-guards";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { writeAdminAuditLog } from "@/lib/admin-audit";
import { requireAdminRole } from "@/lib/admin-auth";
import { db } from "@/lib/db";
import { FISCAL_PROFILE_FIELDS, FiscalProfileError, parseFiscalProfile, saveFiscalProfile } from "@/lib/dte/fiscal-profile";
import { logError } from "@/lib/logger";
import { OperationalError } from "@/lib/operational-error";

const PATH = "/admin/settings/fiscal";
/** Un `<NIT>.crt` de Hacienda pesa unos pocos KB. */
const MAX_CERTIFICATE_BYTES = 64 * 1024;

export async function updateFiscalProfile(formData: FormData) {
  const adminUser = await requireAdminRole("ADMIN");
  assertAdminWriteEnabled();

  // Las contrasenas no se recortan: un espacio puede ser parte de ellas.
  const raw = Object.fromEntries(FISCAL_PROFILE_FIELDS.map((field) => {
    const value = formData.get(field);
    return [field, typeof value === "string" ? value : ""];
  }));
  const parsed = parseFiscalProfile(raw);
  if (!parsed.ok) redirect(`${PATH}?estado=invalid&campo=${encodeURIComponent(parsed.field)}`);
  const file = formData.get("certificate");
  if (file instanceof File && file.size > MAX_CERTIFICATE_BYTES) redirect(`${PATH}?estado=certificate_invalid`);
  const certificateXml = file instanceof File && file.size > 0 ? await file.text() : null;

  let outcome = "updated";
  try {
    await db.$transaction(async (tx) => {
      const saved = await saveFiscalProfile(tx, parsed.data, certificateXml);
      await writeAdminAuditLog(tx, {
        action: saved.created ? "fiscal_profile.created" : "fiscal_profile.updated",
        adminUserEmail: adminUser.email,
        adminUserId: adminUser.id,
        entityId: saved.profile.id,
        entityLabel: saved.profile.legalName,
        entityType: "FiscalProfile",
        // Nunca una contrasena: solo que cambio.
        metadata: {
          credentialsChanged: saved.credentialsChanged,
          certificateChanged: saved.certificateChanged,
          environment: saved.profile.environment,
          environmentChanged: saved.environmentChanged,
          issueOrdersPaidFrom: saved.profile.issueOrdersPaidFrom?.toISOString() ?? null,
        },
      });
    });
  } catch (error) {
    if (error instanceof FiscalProfileError) outcome = error.code;
    // Falta o es invalida la llave que sella las credenciales (DTE_CREDENTIALS_KEY).
    else if (error instanceof OperationalError) outcome = "credentials_key";
    else {
      logError({ context: "admin-settings-action" }, error);
      outcome = "error";
    }
  }

  revalidatePath(PATH);
  redirect(`${PATH}?estado=${outcome}`);
}
