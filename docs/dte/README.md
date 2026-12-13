# Facturación electrónica (DTE)

Fecha: 2026-12-11. Estado: cimientos, checkout con documento fiscal, emisión de Factura (01) y
Crédito Fiscal (03), invalidación, Nota de Crédito (05), Evento de Retorno, contingencia y
avisos a operaciones construidos y probados contra el simulador y los JSON Schemas oficiales. Nada se ha transmitido a Hacienda
todavía: la sociedad aún no tiene credenciales. Producción sigue en `DTE_MODE="manual"`.

Falta: la acreditación (correr las pruebas mínimas contra Hacienda y pasar a producción).

Castillo emite sus Documentos Tributarios Electrónicos **directo al Ministerio de Hacienda**
(Sistema de Transmisión, gestor propio), sin proveedor intermedio. El código vive en
`src/lib/dte/`.

## Fuente de verdad

La documentación oficial manda sobre este documento y sobre cualquier blog. Está descrita en
[`oficial/README.md`](oficial/README.md); los JSON Schemas y el libro de catálogos están en el
repo y las pruebas los leen.

Vigente: **Normativa de Cumplimiento de los DTE versión 2.0** (25 de mayo de 2026). Los gestores
propios pudieron seguir en la versión 1.2 hasta el 1 de diciembre de 2026 según el aviso de
Hacienda que reproducen los proveedores; el texto de la normativa no fija la fecha. Aquí se
construye solo contra 2.0.

| Documento o evento | Esquema | Versión |
|---|---|---|
| Factura (01) | `v2/fe-f-v2.json` | 2 |
| Comprobante de Crédito Fiscal (03) | `v4/fe-ccf-v4.json` | 4 |
| Nota de Crédito (05) | `v4/fe-nc-v4.json` | 4 |
| Invalidación | `v3/invalidacion-schema-v3.json` | 3 |
| Contingencia | `v4/contingencia-schema-v4.json` | 4 |
| Retorno | `v1/fe-eret-v1.json` | 1 |

## Lo que Hacienda exige (verificado en los manuales oficiales)

Manual Tecnológico para la Integración del Sistema de Transmisión v2.0:

- Hosts: pruebas `https://apitest.dtes.mh.gob.sv`, producción `https://api.dtes.mh.gob.sv`.
  Rutas **sin barra final**. Toda llamada lleva `User-Agent`.
- Autenticación: `POST /seguridad/auth`, formulario `user` (NIT) y `pwd`. El token dura 24 h en
  producción y 48 h en pruebas. La contraseña tiene de 13 a 25 caracteres, **no vence** y se
  cambia desde la consola de Hacienda. Más de tres errores bloquean al usuario.
- Recepción: `POST /fesv/recepciondte`. Sin respuesta en 8 s, primero consultar
  (`POST /fesv/recepcion/consultadte`) y solo si no llegó, reenviar; máximo dos reenvíos y
  después contingencia.
- Invalidación: `POST /fesv/anulardte`. Contingencia: `POST /fesv/contingencia`. Lotes:
  `POST /fesv/recepcionlote` (hasta 100 DTE) y `GET /fesv/recepcion/consultadtelote/{codigoLote}`.
- QR de la versión legible:
  `https://admin.factura.gob.sv/consultaPublica?ambiente={00|01}&codGen={código}&fechaEmi={AAAA-MM-DD}`.
- Al receptor se le entrega la representación gráfica **y** el archivo JSON, que lleva la
  estructura de datos más `firmaElectronica` y `selloRecibido`.
- La infraestructura del emisor debe operar en jurisdicciones con tratado de extradición y
  asistencia legal mutua con El Salvador (sección 6.4). Confirmar la región de Railway antes
  de producción.

Manual Funcional del Sistema de Transmisión v2.0:

- Número de control: `DTE-01-M001P001-000000000000001`. Establecimiento `M`, `S`, `B` o `P` más
  tres números; punto de venta `P` más tres números; correlativo de 15 dígitos, secuencial,
  sin repetirse en un año calendario.
- Redondeo: 8 decimales por ítem, 2 en el resumen, holgura de un centavo.
- Invalidación: Factura hasta tres meses desde el sello; CCF, notas y eventos hasta el décimo
  día hábil del mes siguiente al período del sello.
- Pruebas mínimas para acreditar el gestor (sección XXIV):

  | Tipo | Pruebas exitosas |
  |---|---|
  | Factura | 90 |
  | Comprobante de Crédito Fiscal | 75 |
  | Nota de Crédito | 50 |
  | Evento de Invalidación | 5 |
  | Evento de Contingencia | 5 |
  | Evento de Retorno | 5 |

Aviso de la DGII del 5 de septiembre de 2024: en ventas a consumidor final menores a
USD 25,000 está **prohibido exigir** documento de identidad o correo. El checkout los ofrece,
nunca los pide como condición.

## Pendiente de confirmar

- A qué ruta se transmite el Evento de Retorno: el Manual Tecnológico no la lista. El código
  lo envía por recepción (`/fesv/recepciondte`) con tipo `18`, porque CAT-002 lo cataloga junto
  a los DTE. Es una inferencia: confirmarla en el ambiente de pruebas.
- En los eventos de invalidación y retorno, `codEstableMH` y `codPuntoVentaMH`: se envían los
  mismos códigos del número de control (`M001`, `P001`) y los códigos internos van `null`.
- En la nota de crédito, el IVA por ítem (13 % de la venta gravada, 8 decimales) sumado puede
  diferir en menos de un centavo del IVA del resumen, que repite el del CCF.
- Cómo asigna Hacienda los códigos de establecimiento y punto de venta.
- Con el contador: tratamiento fiscal del envío (hoy IVA incluido, regla provisional).
- Contingencia: `version` del envío por lote (se usa `1`, según el ejemplo del Manual
  Tecnológico; no hay esquema oficial de lotes) y si Hacienda acepta un evento reenviado con
  el mismo código y fechas actualizadas cuando el intento anterior no tuvo respuesta.

## Configuración

| Variable | Uso |
|---|---|
| `DTE_MODE` | `manual` (no emite), `mock` (simulado; prohibido en producción), `mh` (real). |
| `DTE_FIRMADOR_URL` | Solo si se firma con el contenedor oficial en vez de en proceso. HTTPS, red privada de Railway, o `localhost` fuera de producción. |
| `DTE_CREDENTIALS_KEY` | Sella la contraseña de la API y la del certificado en `FiscalProfile`. 32+ caracteres. |
| `DTE_PRODUCTION_ENABLED` | `true` para transmitir al ambiente productivo. Pruebas no la necesita. |

Los hosts de Hacienda no son configurables: están fijos en `src/lib/dte/config.ts`.

### Perfil fiscal

Los datos del emisor se cargan en `/admin/settings/fiscal` (solo rol ADMIN): razón social, NIT,
NRC, actividad económica, domicilio, códigos de establecimiento y punto de venta, responsable
de los eventos de invalidación, ambiente de Hacienda, fecha desde la que se emite y
credenciales.

- Las dos contraseñas (API de Hacienda y certificado) y el certificado de firma (`<NIT>.crt`)
  solo se escriben: se guardan sellados con `DTE_CREDENTIALS_KEY` y no vuelven al navegador. Un
  campo vacío conserva lo actual. El certificado se rechaza si es de otro NIT o no abre con la
  contraseña.
- Cambiar de ambiente exige dar de nuevo las dos contraseñas y, si había uno, el certificado:
  pruebas y producción tienen credenciales distintas.
- Si Hacienda rechazó la contraseña de la API, la pantalla lo avisa y la emisión queda en pausa
  hasta guardar la correcta.
- Sin fecha de inicio (`issueOrdersPaidFrom`) no se emite nada.
- Cada guardado queda en la bitácora de auditoría, sin secretos.
- Cambiar el ambiente a producción no basta para transmitir a producción: además hace falta
  `DTE_PRODUCTION_ENABLED=true` en el servidor.

### Firma

La tienda corre en Vercel, que no ejecuta contenedores. Por eso se firma **dentro de la app**
(`src/lib/dte/signer.ts`) con el certificado que entrega Hacienda (`<NIT>.crt`).

- El `.crt` no es un X.509: es un XML con la llave privada PKCS#8 en claro y el SHA-512 de su
  contraseña. El archivo entero es el secreto. Se guarda sellado con `DTE_CREDENTIALS_KEY` en
  `FiscalProfile.encryptedCertificate`, nunca en git ni en una variable de entorno, y no vuelve
  al navegador. Antes de guardarlo se comprueba que sea del NIT del emisor y que abra con la
  contraseña.
- El resultado es idéntico, byte por byte, al del firmador oficial
  `svfe/svfe-api-firmador:v20260316`: misma serialización (Jackson con pretty printer), mismo
  JWS `RS512`, mismos errores (803 contraseña, 809 NIT). Lo comprueba
  `src/lib/dte/signer.parity.test.ts` contra la imagen oficial.
- Pruebas y producción usan certificados distintos: al cambiar de ambiente se carga el nuevo.

Sin certificado cargado se usa el contenedor oficial en `DTE_FIRMADOR_URL` (desarrollo local o
un servidor propio). Elige el certificado por NIT: el `<NIT>.crt` se monta en `/uploads` y la
contraseña de la llave viaja en cada petición. No tiene autenticación: nunca exponerlo a
internet.

Paridad, con el contenedor levantado:

```bash
docker compose --profile fiscal up -d firmador
DTE_FIRMADOR_PARITY_URL=http://127.0.0.1:8113 npx vitest run src/lib/dte/signer.parity.test.ts
```

Contenedor oficial en local:

```bash
mkdir -p volumes/firmador/uploads   # copiar aquí <NIT>.crt
docker compose --profile fiscal up firmador
curl http://localhost:8113/firmardocumento/status
```

El código 803 del firmador ("No existe llave publica para este nit") significa contraseña
incorrecta **o** certificado ausente; solo el log del contenedor los distingue.

### Credenciales rechazadas

Hacienda bloquea al usuario después de tres contraseñas incorrectas seguidas. Cuando rechaza
el login, el rechazo queda anotado contra la revisión de las credenciales
(`FiscalProfile.authRejectedRevision`) y nadie vuelve a intentar: ni el cron ni los pagos.
Los documentos quedan firmados y esperando. Al guardar credenciales nuevas sube la revisión y la
emisión sigue sola. Una falla de red o un 5xx no cuenta como rechazo.

### Simulador

La suite E2E corre con `DTE_MODE=mock` (lo fija `scripts/run-e2e.ts`; solo se admite con la
base aislada de E2E). `tests/e2e/fiscal-reversal.spec.ts` recorre perfil fiscal, compra,
Factura sellada y cancelación con invalidación.

Con `DTE_MODE="mock"` la firma y Hacienda se simulan en proceso (`src/lib/dte/mock.ts`). Un
texto dentro del documento elige el resultado: `MOCK-RECHAZO`, `MOCK-OBSERVA`, `MOCK-CAIDA`.
Una contraseña con `MOCK-BAD` es rechazada.

## Cómo se emite

`ensureOrderDte(orderNumber)` (`src/lib/dte/emit.ts`) corre después de confirmar el pago, tras
Boxful y antes del correo. Es idempotente y nunca lanza: un problema fiscal no afecta el cobro
ni el estado de la orden. El cron de cada cinco minutos (`runDteMaintenance`) retoma lo que
quedó a medias y las órdenes pagadas sin documento.

1. Borrador: reserva el correlativo, asigna código de generación y guarda el JSON.
2. Firma: guarda el JWS una sola vez.
3. Transmisión: si ya hubo un intento, primero consulta a Hacienda; después envía.
4. Resultado: `ISSUED`, `ISSUED_WITH_OBSERVATIONS` o `REJECTED`. Sin respuesta queda
   `TRANSMITTING` y se reintenta con el mismo documento firmado.

Solo se emite para órdenes pagadas desde `FiscalProfile.issueOrdersPaidFrom`. Mientras esté
vacío no se emite nada: así el historial anterior a la puesta en marcha no se factura de golpe.

La forma de pago se declara como tarjeta de crédito (CAT-017 `03`) porque el cobro con Wompi
no distingue débito de crédito en lo que se guarda. Pendiente de ratificar con el contador.

## Documento fiscal en el checkout

El comprador elige entre **Factura** (por defecto) y **Crédito fiscal**.

- Factura: no pide nada. Puede agregar DUI o NIT si quiere; nunca es condición para comprar.
- Crédito fiscal: nombre o razón social, NIT, NRC, giro (CAT-019), distrito del domicilio
  fiscal (de ahí salen departamento y municipio) y dirección. Todos obligatorios.

Lo declarado se guarda en `OrderFiscalData` y forma parte de la huella de idempotencia del
checkout. Si a una orden de crédito fiscal le faltan datos, no se emite nada: nunca se degrada
a Factura por cuenta propia.

### Cómo se separa el IVA en el crédito fiscal

La tienda cobra precios con IVA incluido y el CCF declara montos sin IVA. Por ítem, precio y
venta netos van con 8 decimales. En el resumen, la venta gravada es esa suma redondeada al
centavo y el IVA es lo que falta para llegar a lo cobrado. Así `totalPagar` coincide con el
cargo a la tarjeta, y el IVA queda a menos de un centavo del 13 % de la venta gravada: dentro
de la holgura de un centavo que fija Hacienda. Ningún CCF se ha transmitido aún a Hacienda;
esta regla hay que confirmarla en el ambiente de pruebas.

## Cancelaciones y reembolsos

Cancelar o reembolsar una orden con documento sellado es una decisión fiscal, nunca
automática. En el panel de la orden, administración o contabilidad elige una acción al cambiar
el estado a cancelada o reembolsada:

| Acción | Aplica a | Efecto |
|---|---|---|
| Invalidar | Factura y CCF, dentro de su plazo | Evento de invalidación v3, motivo 2 (rescindir la operación). Sellado, el documento queda anulado. Si Hacienda lo rechaza, el documento vuelve a su estado sellado. |
| Evento de retorno | Factura, hasta 3 meses | Evento v1 por el total. La Factura sigue vigente. |
| Nota de crédito | CCF | DTE 05 v4 por el total, con su propio número de control. El CCF sigue vigente. |
| Decidir después | Cualquiera | La orden cambia; el documento queda vigente y marcado en su bitácora. |

Reglas:

- Los demás roles pueden cambiar el estado, pero la decisión fiscal queda pendiente.
- Mientras el documento de venta espera respuesta de Hacienda, la orden no se puede cancelar.
- Una sola reversión viva por documento (índice parcial en la base). Una rechazada no cuenta.
- La transacción que cambia la orden solo crea el borrador. Firma y transmisión ocurren
  después del commit; si Hacienda no responde, el cron lo retoma con el mismo evento firmado.
- La invalidación exige identificar a quien realiza el evento (nombre, tipo y número de
  documento), que se carga en el perfil fiscal. Sin eso no se genera.
- Plazo de invalidación: orientación en pantalla, no compuerta. La autoridad es Hacienda.

No soportado todavía: devoluciones parciales, invalidación con documento sustituto (motivos
1 y 3) e invalidar una nota de crédito o un retorno ya sellados. Hacienda no permite invalidar
una Factura con retorno vigente ni un CCF con nota de crédito vigente.

Código: `src/lib/dte/reversal.ts`, `src/lib/dte/builders/{invalidacion,nota-credito,retorno}.ts`
y el gancho en `updateOrderStatusForAdmin` (`src/lib/admin-orders.ts`).

## Reconciliación y contingencia

El cron de cada cinco minutos (`/api/internal/expire-payment-reservations`) llama a
`runDteMaintenance` (`src/lib/dte/maintenance.ts`). Cada paso falla por separado:

1. **A contingencia.** Una venta, nota de crédito o retorno firmado que Hacienda no respondió
   ni al primer envío ni al reintento del cron, con más de 5 minutos, pasa a
   `CONTINGENCY_PENDING`. Se guarda su variante diferida (`DtePayload` `CONTINGENCY`): el mismo
   JSON con `tipoModelo 2`, `tipoOperacion 2` y `tipoContingencia 1` (CAT-005, Hacienda no
   disponible). Mismo código de generación y número de control. Las invalidaciones no entran:
   se reenvían tal cual.
2. **Retomar** lo que quedó a medias, con consulta antes de cualquier reenvío.
3. **Contingencia**, hasta donde Hacienda responda:
   - Abre un lote (`DteContingencyBatch`, uno vivo a la vez por índice parcial) con hasta 100
     documentos, consultando antes cada uno: si el último envío normal sí llegó, se registra
     ese sello y no se informa.
   - Evento de contingencia v4. Mientras no tenga sello se rehace y refirma en cada intento,
     con el mismo código: el lote casi siempre se abre con Hacienda caída, y el evento declara
     hora de transmisión y fin de la caída. En cada intento suma los documentos que entraron
     a contingencia entretanto.
   - Con el sello del evento (`eventSealedAt`): un documento solo va por la recepción normal;
     dos o más, por lote (`/fesv/recepcionlote`) y luego se consulta su resultado. El sello
     queda marcado `via: "CONTINGENCY"` en `mhResponse`.
   - Evento rechazado: los documentos se informan en un evento nuevo pasadas 2 horas.
4. **Sellos tardíos.** Un rechazo tras más de un envío puede ser solo "duplicado". Durante 30
   minutos se consulta; si aparece sello, el documento pasa a sellado en vez de rechazado.
5. **Avisos** (`src/lib/dte/alerts.ts`, tabla `DteAlert`).

Plazos de Hacienda: evento hasta 24 horas después de superada la causa; documentos hasta 72
horas después del sello del evento. No se imponen en código: se avisa antes (12 y 48 horas).

Sin responsable de eventos en el perfil fiscal la contingencia no avanza y se avisa.

### Avisos a operaciones

Mismos destinos que Boxful: `OPS_ALERT_EMAIL`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`. Cada
aviso es una fila con llave propia (no se repite) que se encola en la misma transacción del
hecho; el cron los envía agrupados y un canal caído no lo pierde. Nunca llevan datos del
cliente: número de orden, código y mensaje de Hacienda.

| Código | Cuándo |
|---|---|
| `DTE_REJECTED` | Hacienda rechazó un documento. |
| `AUTH_REJECTED` | Hacienda rechazó la contraseña de la API; la emisión queda en pausa. |
| `DTE_STUCK` | Documento en vuelo por más de 30 minutos. |
| `CONTINGENCY_OPEN` | Se abrió un lote de contingencia. |
| `CONTINGENCY_BLOCKED` | Falta el responsable de eventos en el perfil fiscal. |
| `CONTINGENCY_EVENT_REJECTED`, `CONTINGENCY_LOT_REJECTED` | Hacienda rechazó evento o lote. |
| `CONTINGENCY_OVERDUE` | Evento sin sello tras 12 h o lote sin resolver tras 48 h. |
| `CERTIFICATE_EXPIRING` | Certificado a 30 y 7 días de vencer, y vencido. |
| `API_PASSWORD_EXPIRING` | Contraseña de la API a 14 y 3 días de sus 90, y vencida. Cuenta desde que se guarda en el perfil fiscal (`apiPasswordChangedAt`). |

## Entrega al receptor

Manual Tecnológico v2.0, secciones 5 y 6.5: el receptor recibe la representación gráfica (PDF
con QR de consulta pública) y el archivo JSON con la estructura de datos, la firma electrónica
(`firmaElectronica`) y el sello de recepción (`selloRecibido`).

- PDF (`src/lib/dte/pdf.tsx`, `@react-pdf/renderer` y `qrcode`) y JSON
  (`src/lib/dte/representation.ts`) salen del JSON que Hacienda selló: el normal o su variante
  de contingencia. Nada sale de la orden de hoy.
- **No se almacenan aparte.** El documento firmado y el sello viven en la base, de escritura
  única y con sus respaldos; el PDF y el JSON se regeneran iguales cuando se piden. Por eso no
  hace falta un bucket privado.
- El QR apunta a
  `https://admin.factura.gob.sv/consultaPublica?ambiente=…&codGen=…&fechaEmi=…`.
- En ambiente de pruebas el PDF lleva "SIN VALIDEZ FISCAL" y el asunto del correo, `[PRUEBAS]`.
  Un documento invalidado lleva "ANULADO".

Correo (`src/lib/dte/delivery.ts`): lo envía el cron, no el pago, para no alargar la respuesta
al proveedor de pagos.

- Un correo por documento sellado (Factura, CCF, nota de crédito) con PDF y JSON adjuntos
  (`deliveredAt`). Si después se invalida, otro con el PDF anulado (`voidNoticeSentAt`).
- Destinatario: el correo del receptor en el documento; si no hay, el de la orden.
- Toma exclusiva por documento y llave de idempotencia del proveedor: no se envía dos veces.
  Un fallo se reintenta en la siguiente pasada y queda en `EmailLog` y en la bitácora.
- Solo lo emitido desde la fecha de arranque del perfil fiscal.

Descarga: `/api/dte/{id}/pdf` y `/api/dte/{id}/json`. La puede usar quien puede ver la orden:

- el personal que ve pedidos en el panel;
- el cliente con sesión dueño de la orden;
- quien tiene el enlace de la orden con su token (compras como invitado).

A cualquier otro se le responde 404. Los enlaces están en la página de la orden del cliente y en
el panel.

## Operación desde el panel

`/admin/dte` (ADMIN y ACCOUNTING; entrada "Facturación" del menú):

- Vistas: requieren atención (rechazos sin reemitir, contingencia, documentos en vuelo con
  error), rechazados, contingencia, en proceso, emitidos y todos. Últimos avisos a operaciones.
- **Reintentar** un documento en vuelo: libera su toma y lo trabaja ya, con la misma consulta
  previa a reenviar que hace el cron.
- **Reemitir** una venta rechazada (`src/lib/dte/admin.ts`). Hacienda no sella un rechazo: se
  emite otro documento, con código de generación y número de control nuevos, armado con los
  datos de hoy de la orden y del perfil. La rechazada queda con `supersededAt` y deja de ser la
  venta viva (el índice parcial `InvoiceDte_one_live_sale_per_order` la excluye).
- Antes de reemplazar, la reemisión se asegura de que el rechazo no esconda un sello:
  - si la reconciliación aún puede encontrarlo (más de un envío, o contingencia, hace menos de
    media hora), se rechaza la acción y hay que esperar;
  - se consulta una vez a Hacienda; si el documento está sellado, se registra el sello y no se
    reemite.
- Si la venta nueva no llega a crearse, el cron la crea: una orden pagada sin venta viva.
- **Ejecutar el barrido ahora** corre el mismo paso del cron.
- Cada acción queda en la auditoría del panel (`dte.retried`, `dte.reissued`, `dte.recovered`,
  `dte.sweep`).

## Modelo de datos

- `InvoiceDte`: un documento o evento. Una orden acumula varios (venta, invalidación, nota de
  crédito, retorno); un índice parcial garantiza una sola venta viva por orden.
- `DtePayload`: el JSON firmado y su JWS, de escritura única (lo impone un trigger).
- `DteEvent`: bitácora por documento.
- `DteSequence`: correlativo por tipo, establecimiento y punto de venta.
- `DteContingencyBatch`: evento de contingencia y su lote.
- `DteAlert`: avisos fiscales a operaciones, con su estado por canal.
- `FiscalProfile`: datos del emisor y credenciales selladas.
- `OrderFiscalData`: lo que el cliente pidió y declaró en el checkout.

## Trámites antes de poder probar contra Hacienda

1. NIT y NRC de la sociedad; inscripción como contribuyente de IVA. El código de actividad
   económica debe coincidir con la tarjeta de IVA (para repuestos nuevos: 45301).
2. Códigos de establecimiento y punto de venta.
3. Autorización en línea como emisor de DTE y certificado de firma electrónica.
4. Solicitud de ingreso al ambiente para pruebas.
5. Correr las pruebas mínimas (ver abajo); con la aprobación llegan certificado y credenciales
   productivas.

## Pruebas mínimas

Hacienda da dos meses desde el ingreso al ambiente de pruebas, y solo cuentan los documentos
con sello. `npm run dte:pruebas` (`src/lib/dte/test-suite.ts`) los emite:

- Crea órdenes sintéticas (`PRUEBA-MH-…`) ya entregadas, con productos, cantidades, envío y
  receptores variados (consumidor anónimo, con DUI, con DUI y dirección). El receptor de los CCF
  es el propio emisor: un contribuyente que Hacienda conoce.
- Las emite por la misma ruta que una venta: `ensureOrderDte`, y para notas de crédito,
  invalidaciones y retornos `createReversalDraft` + `resumeDte`.
- Contingencia: cinco grupos de dos facturas firmadas que "no llegan" (la transmisión se
  simula caída), cada uno con su evento y su lote, por el mismo `drainContingency` del cron.
  Esas facturas cuentan para las 90.
- Cada corrida completa lo que falta y se puede interrumpir. `--maximo N` limita los documentos
  nuevos; `--reporte` solo escribe el reporte. Tres rechazos seguidos la detienen.
- Reporte CSV (`dte-pruebas-AAAA-MM-DD.csv`, o `--salida`): orden, tipo, estado, número de
  control, código de generación, sello y mensaje de rechazo.
- Se niega si el perfil fiscal está en producción, si `DTE_MODE=manual`, o si faltan
  credenciales, fecha de arranque o responsable de eventos.
- A las órdenes sintéticas no se les envía correo ni aparecen pendientes en bodega.
- No cubre "Operaciones Especiales": esta tienda no las hace. Confirmar con Hacienda si igual
  se exigen.

Se corre en una máquina con acceso a la base del ambiente de pruebas:

```sh
DTE_MODE=mh DATABASE_URL=… DTE_CREDENTIALS_KEY=… npm run dte:pruebas -- --maximo 20
```
