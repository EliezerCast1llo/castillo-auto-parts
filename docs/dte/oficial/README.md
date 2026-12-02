# Documentación oficial de Hacienda

Descargada el 2026-12-02 de <https://factura.gob.sv/informacion-tecnica-y-funcional/>.

En el repo están solo los archivos que el código y las pruebas leen:

| Archivo | Fecha en el portal | SHA-256 (inicio) |
|---|---|---|
| `json-schemas/` (`svfe-json-schemas.zip`) | 11 de agosto de 2026 | `8587a7d679b22f87` |
| `catalogos-facturacion-electronica.xlsx` | 1 de julio de 2026 | `e86d7edc503d8765` |

Los manuales son PDF grandes y no se versionan. Se consultaron estas ediciones:

| Documento | Fecha en el portal | SHA-256 (inicio) |
|---|---|---|
| Manual Técnico para la Integración Tecnológica del Sistema de Transmisión v2 | 25 de mayo de 2026 | `fb98db437c6867db` |
| Manual Funcional del Sistema de Transmisión (v2.0) | 25 de mayo de 2026 | `48db018059138c9e` |
| Normativa de Cumplimiento de los DTE, versión 2.0 | 25 de mayo de 2026 | `89b275140f8090d9` |
| Catálogos – Facturación Electrónica (PDF) | 1 de julio de 2026 | `aeb51e3983bb5ab9` |
| Manual para la Solicitud de Ingreso al ambiente para pruebas | 21 de septiembre de 2026 | `ec54d4b4ebb6bbc3` |
| Manual de Acreditamiento y obtención de certificado de Firma Electrónica | 25 de mayo de 2026 | `88878eb12b117a20` |
| Manual de Usuario de Consulta Pública de los DTE y Eventos | 25 de mayo de 2026 | `d2de737f439f3c0b` |
| Guía del Proceso de Incorporación para ser Emisor de DTE | 19 de diciembre de 2025 | `bae5aa10c0172595` |
| Manual para la obtención de la Autorización como Emisor de DTE | 25 de mayo de 2026 | `b4f2ae55cbc7043f` |
| Manual de Usuario del Sitio de Emisores DTE 1.4 | 6 de octubre de 2026 | `790e9d25e23a8ba8` |

Al actualizar los esquemas o catálogos: reemplazar los archivos, correr `npm test` (las pruebas
de `src/lib/dte` comparan versiones, patrones y catálogos contra ellos) y actualizar esta tabla.
