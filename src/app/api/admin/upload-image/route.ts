/**
 * POST /api/admin/upload-image
 *
 * Sube una imagen de producto a Cloudflare R2 y registra el record en DB.
 *
 * Request: multipart/form-data
 *   file      — archivo de imagen (JPEG, PNG o WebP, máx 5 MB)
 *   productId — ID del producto al que pertenece la imagen
 *   alt       — texto alternativo (opcional, default: nombre del producto)
 *   isPrimary — "true" si es la imagen principal (opcional)
 *
 * Response 200:
 *   { imageId: string, url: string, isPrimary: boolean }
 *
 * Response 400: validación fallida
 * Response 401: no autenticado
 * Response 404: producto no encontrado
 * Response 500: error de upload o DB
 */

import { isDemoMode } from "@/lib/site-mode";
import { logError } from "@/lib/logger";
import { type NextRequest, NextResponse } from "next/server";
import { getAdminUserForHandler } from "@/lib/admin-auth";
import { writeAdminAuditLog } from "@/lib/admin-audit";
import { enforceRateLimit } from "@/lib/api-rate-limit";
import { db } from "@/lib/db";
import { createAdminImageRateLimiter, type AsyncRateLimiter } from "@/lib/rate-limit-redis";
import {
  buildR2Key,
  hasValidImageMagicBytes,
  isAllowedImageMimeType,
  isValidProductId,
  MAX_IMAGE_SIZE_BYTES,
  uploadToR2,
} from "@/lib/r2";

let _uploadRateLimiter: AsyncRateLimiter | undefined;

export async function POST(request: NextRequest) {
  // 1. Autenticación y autorización admin (solo ADMIN y MARKETING)
  const auth = await getAdminUserForHandler("ADMIN", "MARKETING");
  if ("response" in auth) return auth.response;
  if (isDemoMode()) return NextResponse.json({ error: "Panel de demostración: solo lectura." }, { status: 403 });

  // 2. Rate limit por usuario admin (no por IP: el x-forwarded-for es spoofeable y
  //    permitiría dejar a un admin fuera de subir imágenes con 30 requests). Tras
  //    auth, la key es el id del admin: no se puede falsificar ni afecta a otros.
  const limiter = (_uploadRateLimiter ??= createAdminImageRateLimiter());
  const limited = await enforceRateLimit(
    limiter,
    `admin-upload:user:${auth.user.id}`,
    "Demasiadas solicitudes de subida. Intenta en un momento.",
  );
  if (limited) return limited;

  // 2. Leer multipart form
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json({ error: "Request inválido" }, { status: 400 });
  }

  const file = formData.get("file");
  const productId = formData.get("productId");
  const altRaw = formData.get("alt");
  const isPrimaryRaw = formData.get("isPrimary");

  // 3. Validar campos
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "Campo 'file' requerido" }, { status: 400 });
  }

  if (typeof productId !== "string" || !productId.trim()) {
    return NextResponse.json({ error: "Campo 'productId' requerido" }, { status: 400 });
  }

  if (!isValidProductId(productId)) {
    return NextResponse.json({ error: "productId inválido" }, { status: 400 });
  }

  if (!isAllowedImageMimeType(file.type)) {
    return NextResponse.json(
      { error: "Tipo de archivo no permitido. Usa JPEG, PNG o WebP." },
      { status: 400 },
    );
  }

  if (file.size > MAX_IMAGE_SIZE_BYTES) {
    return NextResponse.json(
      { error: "La imagen no puede superar 5 MB." },
      { status: 400 },
    );
  }

  // 4. Verificar que el producto existe
  const product = await db.product.findUnique({
    where: { id: productId },
    select: { id: true, name: true },
  });

  if (!product) {
    return NextResponse.json({ error: "Producto no encontrado" }, { status: 404 });
  }

  const alt = typeof altRaw === "string" && altRaw.trim() ? altRaw.trim() : product.name;
  const isPrimary = isPrimaryRaw === "true";

  // 5. Leer buffer y verificar magic bytes antes de subir
  const buffer = Buffer.from(await file.arrayBuffer());

  if (!hasValidImageMagicBytes(buffer, file.type)) {
    return NextResponse.json(
      { error: "El contenido del archivo no corresponde al tipo declarado." },
      { status: 400 },
    );
  }

  const key = buildR2Key(productId, file.type);

  let uploadResult: Awaited<ReturnType<typeof uploadToR2>>;
  try {
    uploadResult = await uploadToR2(key, buffer, file.type);
  } catch (error) {
    await logError({ context: "admin-action", outcome: "failed" }, error);
    return NextResponse.json({ error: "Error al subir la imagen" }, { status: 500 });
  }

  // 6. Si es primaria, desmarcar las demás del mismo producto
  try {
    const imageRecord = await db.$transaction(async (tx) => {
      if (isPrimary) {
        await tx.productImage.updateMany({
          where: { productId },
          data: { isPrimary: false },
        });
      }

      // Calcular sortOrder: siguiente al máximo existente
      const maxSort = await tx.productImage.aggregate({
        where: { productId },
        _max: { sortOrder: true },
      });
      const sortOrder = (maxSort._max.sortOrder ?? -1) + 1;

      const created = await tx.productImage.create({
        data: {
          productId,
          url: uploadResult.publicUrl,
          alt,
          sortOrder,
          isPrimary: isPrimary || sortOrder === 0, // primera imagen siempre es primaria
        },
        select: { id: true, url: true, isPrimary: true },
      });

      await writeAdminAuditLog(tx, {
        action: "image.uploaded",
        entityType: "ProductImage",
        entityId: created.id,
        entityLabel: product.name,
        adminUserId: auth.user.id,
        adminUserEmail: auth.user.email,
      });

      return created;
    });

    return NextResponse.json({
      imageId: imageRecord.id,
      url: imageRecord.url,
      isPrimary: imageRecord.isPrimary,
    });
  } catch (error) {
    await logError({ context: "admin-action", outcome: "failed" }, error);
    // Intentar limpiar el objeto de R2 si la DB falla
    try {
      const { deleteFromR2 } = await import("@/lib/r2");
      await deleteFromR2(key);
    } catch (cleanupError) {
      await logError({ context: "admin-action", outcome: "failed" }, cleanupError);
    }

    return NextResponse.json({ error: "Error al guardar la imagen" }, { status: 500 });
  }
}
