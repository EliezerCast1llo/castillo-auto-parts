# Tienda de demostración (issue #154)

`SITE_MODE=demo` compila toda la tienda y permite recorrer inicio, catálogo, vehículo, producto, carrito y checkout. El formulario de checkout se muestra con pago deshabilitado, aviso y enlace de WhatsApp. Los avisos están en español e inglés.

El único punto de selección es `src/lib/site-mode.ts`. Solo el valor exacto `demo` activa este comportamiento. `landing` conserva la portada; vacío, `DEMO`, `demo ` y cualquier valor desconocido conservan la tienda normal y sus requisitos de pago. El valor debe coincidir al construir y arrancar; cambiarlo exige un build nuevo.

## Alcance de los bloqueos

- Checkout: tanto la Server Action como el servicio rechazan antes de leer el carrito, resolver un proveedor o abrir transacciones. No crean órdenes, reservas, pagos, direcciones ni datos fiscales, incluso si llega una clave de reintento antigua.
- Pagos mock y webhooks Wompi/Boxful: 404. Tarifas de envío: lista vacía, sin cotización ni token.
- Los proveedores de pago y envío quedan bloqueados aun con credenciales configuradas. La consulta del catálogo externo desde admin/Boxful tampoco se ejecuta.
- Registro de clientes y avisos de stock: bloqueados en servidor y sin formulario público de captura. OAuth de Google solo permite cuentas ya vinculadas y activas; no puede dar de alta nuevos clientes. El ingreso por contraseña de clientes existentes sigue disponible.
- Admin: mantiene autenticación, roles, login y logout. Las acciones de productos, inventario, CSV, usuarios, órdenes, alertas, ajustes, fiscal y Boxful rechazan cambios. Las rutas de imágenes devuelven 403 para usuarios autenticados. Los formularios de modificación quedan deshabilitados; navegación, filtros y lectura siguen disponibles.
- El carrito de invitado y el de clientes autenticados siguen funcionando. Recuperación de contraseña, desafíos de segundo factor, perfil y direcciones de clientes existentes conservan su comportamiento: el modo demo no hace que toda la base sea de solo lectura.
- El cron de reservas conserva su secreto, la expiración de reservas y la limpieza de desafíos 2FA. En demo omite las tareas diferidas de Boxful y DTE para evitar operaciones externas sobre órdenes previas, aunque esos proveedores estén configurados.
- El storefront emite metadata `noindex`, el proxy agrega `X-Robots-Tag: noindex, nofollow`, y robots.txt desautoriza el rastreo global. `noindex` no es un control de acceso: la tienda es pública.

No se modifica el esquema ni se agregan migraciones. `Product.isDemo` y las consultas de catálogo conservan su comportamiento: se muestran los productos activos de la base seleccionada.

## Configuración para una futura publicación

Este PR no cambia variables de Vercel ni despliega. La publicación requiere aprobación de Eliezer.

Demo en producción solo elimina la exigencia de `PAYMENT_PROVIDER` y `WOMPI_*`. Siguen vigentes los requisitos de PostgreSQL (`DATABASE_URL`, `DIRECT_DATABASE_URL`), secretos separados de auth/admin/carrito/cron, URLs HTTPS, Resend y Upstash. También se mantienen las reglas de `DTE_MODE`; usar `manual` (valor predeterminado). No usar `ALLOW_IN_MEMORY_RATE_LIMIT` en Vercel. No son necesarios Wompi ni Boxful para mostrar el demo.

Antes de publicar, quedan **por confirmar** mediante revisión autorizada de solo lectura:

- Qué base apuntarán las variables Production y si tiene migraciones aplicadas, productos activos y productos `isDemo`.
- Si los productos tienen fotos R2 y cuál es el host; configurar `CLOUDFLARE_R2_PUBLIC_URL` cuando corresponda, sin ampliar los hosts permitidos por conveniencia.
- Si existe el usuario admin que Eliezer usará para mostrar el panel.
- Las variables Production y el deployment que usará el nuevo modo.

Para volver a la portada: construir y desplegar con `SITE_MODE=landing`. Para habilitar ventas: reconstruir con `SITE_MODE` vacío y toda la configuración real de producción.

## Verificación reproducible

Con una base PostgreSQL local de pruebas:

```sh
npm run lint
npm run typecheck
npm test
npm run test:demo
npm run test:e2e
npm run test:landing
```

`test:demo` usa el runner existente para crear, migrar y sembrar un esquema desechable `e2e_*`, construye con `SITE_MODE=demo`, sin `PAYMENT_PROVIDER` ni `WOMPI_*`, y elimina el esquema al finalizar. No lee ni siembra la base de producción.

Antes del navegador, `scripts/demo-startup-smoke.ts` arranca el build con validación real de producción (sin las excepciones de E2E), URLs HTTPS y valores sintéticos de email/Redis que no se invocan en esta prueba de catálogo. Verifica 200 en `/es/catalog` sin Wompi y salida 1 cuando falta base, secreto de carrito o URL Redis. También comprueba que el arranque en modo normal sin Wompi falla. No demuestra conectividad con Resend o Upstash reales.

La fase Playwright usa la excepción existente de entorno E2E aislado para poder probar login y navegación local sin servicios externos. Comprueba traducciones, noindex, rutas públicas, búsqueda por vehículo, cambios de carrito, checkout deshabilitado, envío forzado desde navegador y replay HTTP directo de la acción. Compara filas de órdenes, pagos, datos fiscales, DTE, direcciones y envíos, además de inventario. También prueba login admin, modificación de inventario por POST directo y rechazo de carga/borrado de imágenes.

Las unitarias comprueban todas las acciones admin actuales, rechazo del checkout antes de DB/proveedor, registro/stock, OAuth existente/nuevo, límites de proveedor, cron y matriz de configuración. CI ejecuta la suite habitual, landing y la nueva suite demo.
