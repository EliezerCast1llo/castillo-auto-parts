import type { DteEmisor } from "./common";

/** Emisor de prueba. Ningun dato es real. */
export const emisor: DteEmisor = {
  legalName: "Castillo Comercio y Tecnología, S.A.S. de C.V.", tradeName: "Castillo Auto Parts",
  nit: "0614-010126-101-0", nrc: "123456-7", activityCode: "45301",
  activityDescription: "Venta de partes, piezas y accesorios nuevos para vehículos automotores",
  departamento: "06", municipio: "23", distrito: "14", addressLine: "Calle de prueba #1, San Salvador",
  phone: "2222-3333", email: "facturacion@example.com", establishmentCode: "M001", pointOfSaleCode: "P001",
};
