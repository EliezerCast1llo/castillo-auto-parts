import "server-only";
import { Document, Font, Image, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import QRCode from "qrcode";
import type { DteDeliverable, DteJson } from "./representation";

/**
 * Representacion grafica del DTE: lo minimo que exige Hacienda (identificacion del documento
 * con codigo de generacion, numero de control y sello; emisor; receptor; detalle; totales; QR
 * de consulta publica) en una hoja carta. Todo sale del JSON firmado, nunca de la orden.
 *
 * En ambiente de pruebas lleva la marca "sin validez fiscal"; un documento invalidado, la
 * marca "ANULADO".
 */
const TITLES: Record<string, string> = {
  "01": "FACTURA",
  "03": "COMPROBANTE DE CRÉDITO FISCAL",
  "05": "NOTA DE CRÉDITO",
};

const RELATED: Record<string, string> = { "01": "Factura", "03": "Comprobante de Crédito Fiscal" };

// Un documento fiscal no parte palabras con guiones: nombres y codigos deben leerse enteros.
Font.registerHyphenationCallback((word) => [word]);

const money = (value: number | undefined | null) =>
  `$${(value ?? 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** Precio unitario con los decimales que lleva el JSON (el CCF los separa del IVA con hasta 8). */
const unitPrice = (value: number) =>
  `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 8 })}`;

const styles = StyleSheet.create({
  page: { padding: 32, fontSize: 8.5, fontFamily: "Helvetica", color: "#111" },
  row: { flexDirection: "row", justifyContent: "space-between" },
  title: { fontSize: 12, fontFamily: "Helvetica-Bold", textAlign: "center" },
  subtitle: { fontSize: 9, textAlign: "center", marginTop: 2 },
  box: { borderWidth: 1, borderColor: "#999", borderRadius: 3, padding: 6, marginTop: 8 },
  label: { color: "#555" },
  bold: { fontFamily: "Helvetica-Bold" },
  mono: { fontFamily: "Courier", fontSize: 8 },
  stamp: { fontSize: 11, fontFamily: "Helvetica-Bold", textAlign: "center", padding: 4, marginTop: 6, borderWidth: 1.5 },
  th: { fontFamily: "Helvetica-Bold", borderBottomWidth: 1, borderColor: "#999", paddingBottom: 3 },
  td: { paddingVertical: 2, borderBottomWidth: 0.5, borderColor: "#ddd" },
});

const cols = { qty: { width: "8%" }, desc: { width: "52%" }, price: { width: "14%", textAlign: "right" as const }, disc: { width: "12%", textAlign: "right" as const }, total: { width: "14%", textAlign: "right" as const } };

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Text>
      <Text style={styles.label}>{label}: </Text>
      {children}
    </Text>
  );
}

function DtePdf({ deliverable, qr }: { deliverable: NonNullable<DteDeliverable>; qr: string }) {
  const doc: DteJson = deliverable.document;
  const id = doc.identificacion;
  const r = doc.resumen;
  const receptor = doc.receptor;
  const testing = id.ambiente !== "01";
  const iva = r.totalIva ?? r.tributos?.find((tributo) => tributo.codigo === "20")?.valor ?? 0;
  // La Factura expresa precios con IVA incluido; CCF y nota de credito, sin IVA.
  const ivaIncluded = id.tipoDte === "01";

  return (
    <Document title={`${TITLES[id.tipoDte] ?? "DTE"} ${id.numeroControl}`} author={doc.emisor.nombre}>
      <Page size="LETTER" style={styles.page}>
        <Text style={styles.title}>DOCUMENTO TRIBUTARIO ELECTRÓNICO</Text>
        <Text style={styles.subtitle}>{TITLES[id.tipoDte] ?? `Tipo ${id.tipoDte}`}</Text>
        {testing ? <Text style={[styles.stamp, { color: "#9a6700", borderColor: "#9a6700" }]}>AMBIENTE DE PRUEBAS · SIN VALIDEZ FISCAL</Text> : null}
        {deliverable.voided ? <Text style={[styles.stamp, { color: "#b42318", borderColor: "#b42318" }]}>ANULADO</Text> : null}

        <View style={[styles.row, { marginTop: 8 }]}>
          <View style={[styles.box, { width: "72%", marginTop: 0 }]}>
            <Field label="Código de generación"><Text style={styles.mono}>{id.codigoGeneracion}</Text></Field>
            <Field label="Número de control"><Text style={styles.mono}>{id.numeroControl}</Text></Field>
            <Field label="Sello de recepción"><Text style={styles.mono}>{deliverable.seal}</Text></Field>
            <Field label="Modelo de facturación">{id.tipoModelo === 2 ? "Diferido (contingencia)" : "Previo"}</Field>
            <Field label="Fecha y hora de emisión">{`${id.fecEmi} ${id.horEmi}`}</Field>
            <Field label="Versión del JSON">{String(id.version)}</Field>
          </View>
          <View style={{ width: "26%", alignItems: "center" }}>
            {/* eslint-disable-next-line jsx-a11y/alt-text -- react-pdf Image no admite alt */}
            <Image src={qr} style={{ width: 110, height: 110 }} />
            <Text style={{ fontSize: 6.5, textAlign: "center", color: "#555" }}>Consulta pública en admin.factura.gob.sv</Text>
          </View>
        </View>

        <View style={styles.row}>
          <View style={[styles.box, { width: "49%" }]}>
            <Text style={styles.bold}>EMISOR</Text>
            <Text>{doc.emisor.nombre}</Text>
            {doc.emisor.nombreComercial ? <Text>{doc.emisor.nombreComercial}</Text> : null}
            <Field label="NIT">{doc.emisor.nit}</Field>
            <Field label="NRC">{doc.emisor.nrc}</Field>
            <Field label="Actividad">{doc.emisor.descActividad}</Field>
            <Field label="Dirección">{doc.emisor.direccion.complemento}</Field>
            <Field label="Teléfono">{doc.emisor.telefono}</Field>
            <Field label="Correo">{doc.emisor.correo}</Field>
          </View>
          <View style={[styles.box, { width: "49%" }]}>
            <Text style={styles.bold}>RECEPTOR</Text>
            <Text>{receptor?.nombre ?? "Consumidor final"}</Text>
            {receptor?.nit ? <Field label="NIT">{receptor.nit}</Field> : null}
            {receptor?.nrc ? <Field label="NRC">{receptor.nrc}</Field> : null}
            {receptor?.numDocumento ? <Field label="Documento">{receptor.numDocumento}</Field> : null}
            {receptor?.descActividad ? <Field label="Actividad">{receptor.descActividad}</Field> : null}
            {receptor?.direccion?.complemento ? <Field label="Dirección">{receptor.direccion.complemento}</Field> : null}
            {receptor?.correo ? <Field label="Correo">{receptor.correo}</Field> : null}
            {receptor?.telefono ? <Field label="Teléfono">{receptor.telefono}</Field> : null}
          </View>
        </View>

        {doc.documentoRelacionado?.length ? (
          <View style={styles.box}>
            <Text style={styles.bold}>DOCUMENTO RELACIONADO</Text>
            {doc.documentoRelacionado.map((related) => (
              <Text key={related.numeroDocumento}>
                {`${RELATED[related.tipoDocumento] ?? related.tipoDocumento} · ${related.numeroDocumento} · ${related.fechaEmision}`}
              </Text>
            ))}
          </View>
        ) : null}

        <View style={styles.box}>
          <View style={[styles.row, styles.th]}>
            <Text style={cols.qty}>Cant.</Text>
            <Text style={cols.desc}>Descripción</Text>
            <Text style={cols.price}>{ivaIncluded ? "Precio (IVA inc.)" : "Precio"}</Text>
            <Text style={cols.disc}>Descuento</Text>
            <Text style={cols.total}>Ventas gravadas</Text>
          </View>
          {doc.cuerpoDocumento.map((item) => (
            <View key={item.numItem} style={[styles.row, styles.td]} wrap={false}>
              <Text style={cols.qty}>{String(item.cantidad)}</Text>
              <Text style={cols.desc}>{item.codigo ? `${item.codigo} · ${item.descripcion}` : item.descripcion}</Text>
              <Text style={cols.price}>{unitPrice(item.precioUni)}</Text>
              <Text style={cols.disc}>{money(item.montoDescu)}</Text>
              <Text style={cols.total}>{money(item.ventaGravada)}</Text>
            </View>
          ))}
        </View>

        <View style={styles.row}>
          <View style={[styles.box, { width: "58%" }]}>
            <Field label="Valor en letras">{r.totalLetras}</Field>
          </View>
          <View style={[styles.box, { width: "40%" }]}>
            <Totals label="Ventas gravadas" value={r.totalGravada} />
            {r.subTotal !== undefined ? <Totals label="Subtotal" value={r.subTotal} /> : null}
            {!ivaIncluded ? <Totals label="IVA 13 %" value={iva} /> : null}
            {r.ivaRete || r.ivaRete1 ? <Totals label="IVA retenido" value={r.ivaRete ?? r.ivaRete1 ?? 0} /> : null}
            <Totals label="Monto total de la operación" value={r.montoTotalOperacion} />
            {ivaIncluded ? <Totals label="IVA incluido" value={iva} /> : null}
            {r.totalPagar !== undefined ? <Totals bold label="Total a pagar" value={r.totalPagar} /> : null}
          </View>
        </View>
      </Page>
    </Document>
  );
}

function Totals({ label, value, bold }: { label: string; value: number; bold?: boolean }) {
  return (
    <View style={styles.row}>
      <Text style={bold ? styles.bold : styles.label}>{label}</Text>
      <Text style={bold ? styles.bold : undefined}>{money(value)}</Text>
    </View>
  );
}

export async function renderDtePdf(deliverable: NonNullable<DteDeliverable>): Promise<Buffer> {
  const qr = await QRCode.toDataURL(deliverable.qrUrl, { errorCorrectionLevel: "M", margin: 1, width: 300 });
  return renderToBuffer(<DtePdf deliverable={deliverable} qr={qr} />);
}
