import type { MaterialUnit } from "@/modules/materials/types";

export const demoKey = "CONSTRUCTSTOCK-DEMO-V1";
export const marker = (kind: string, index: number) => `[${demoKey}:${kind}-${String(index + 1).padStart(2, "0")}]`;

export const projects = [
  "Hafenbogen Quartier", "Isarbrücke Sanierung", "Nordpark Logistikzentrum", "Rheinblick Wohnbau",
] as const;

export const sites = [
  { code: "CSD-01", name: "Hafenbogen · Rohbau", city: "Hamburg", address: "Am Sandtorkai 42", project: 0 },
  { code: "CSD-02", name: "Hafenbogen · Ausbau", city: "Hamburg", address: "Am Sandtorkai 44", project: 0 },
  { code: "CSD-03", name: "Isarbrücke · Westufer", city: "München", address: "Isarkai 18", project: 1 },
  { code: "CSD-04", name: "Isarbrücke · Ostufer", city: "München", address: "Isarkai 20", project: 1 },
  { code: "CSD-05", name: "Nordpark · Hallenbau", city: "Hannover", address: "Nordring 86", project: 2 },
  { code: "CSD-06", name: "Rheinblick · Wohnhäuser", city: "Köln", address: "Rheinuferstraße 27", project: 3 },
] as const;

export const suppliers = [
  { name: "Elbe Baustoffhandel GmbH", city: "Hamburg", postalCode: "20457" },
  { name: "Isar Betonwerke GmbH", city: "München", postalCode: "80331" },
  { name: "Nordstahl Handel KG", city: "Hannover", postalCode: "30159" },
  { name: "Rhein Dämmtechnik GmbH", city: "Köln", postalCode: "50667" },
  { name: "Weser Holz & Ausbau GmbH", city: "Bremen", postalCode: "28195" },
  { name: "Main Rohrsysteme KG", city: "Frankfurt am Main", postalCode: "60311" },
  { name: "Spree Elektromaterial GmbH", city: "Berlin", postalCode: "10115" },
  { name: "Ruhr Arbeitsschutz GmbH", city: "Essen", postalCode: "45127" },
] as const;

export const categories = ["Bindemittel", "Beton und Zuschlagstoffe", "Bewehrung", "Mauerwerk", "Holz", "Haustechnik", "Dämmung", "Arbeitsschutz"] as const;

export const materials: ReadonlyArray<{ name: string; category: number; unit: MaterialUnit; price: string; quantity: string; minimum: string }> = [
  { name: "Portlandzement CEM II 25 kg", category: 0, unit: "BAG", price: "7.80", quantity: "150", minimum: "165" },
  { name: "Transportbeton C25/30", category: 1, unit: "CUBIC_METER", price: "128.50", quantity: "85", minimum: "10" },
  { name: "Betonstahl B500B Ø12", category: 2, unit: "TON", price: "845.00", quantity: "70", minimum: "8" },
  { name: "Kalksandstein 240 × 115", category: 3, unit: "PIECE", price: "2.35", quantity: "180", minimum: "25" },
  { name: "Mauermörtel M10 25 kg", category: 0, unit: "BAG", price: "6.20", quantity: "130", minimum: "20" },
  { name: "Sand 0/4 gewaschen", category: 1, unit: "TON", price: "32.40", quantity: "110", minimum: "15" },
  { name: "Kies 8/16", category: 1, unit: "TON", price: "37.60", quantity: "110", minimum: "15" },
  { name: "Schalholz Fichte 24 mm", category: 4, unit: "SQFT", price: "12.80", quantity: "145", minimum: "18" },
  { name: "Bauholz KVH 60 × 120", category: 4, unit: "METER", price: "8.90", quantity: "100", minimum: "12" },
  { name: "PE-HD Rohr DN110", category: 5, unit: "METER", price: "18.30", quantity: "110", minimum: "14" },
  { name: "PVC Abwasserrohr DN50", category: 5, unit: "METER", price: "5.80", quantity: "120", minimum: "15" },
  { name: "Mineralwolle WLG 035", category: 6, unit: "SQFT", price: "9.60", quantity: "125", minimum: "18" },
  { name: "EPS Fassadendämmung 100 mm", category: 6, unit: "SQFT", price: "14.10", quantity: "115", minimum: "18" },
  { name: "XPS Perimeterdämmung 80 mm", category: 6, unit: "SQFT", price: "17.40", quantity: "115", minimum: "18" },
  { name: "Gipskartonplatte 12,5 mm", category: 3, unit: "PIECE", price: "8.70", quantity: "155", minimum: "20" },
  { name: "Bewehrungsmatte Q188A", category: 2, unit: "PIECE", price: "54.00", quantity: "95", minimum: "12" },
  { name: "Baustahlträger HEA 120", category: 2, unit: "METER", price: "67.20", quantity: "85", minimum: "10" },
  { name: "Schottertragschicht 0/32", category: 1, unit: "TON", price: "29.80", quantity: "100", minimum: "12" },
  { name: "Bitumenabdichtung 2K", category: 6, unit: "BAG", price: "43.50", quantity: "100", minimum: "12" },
  { name: "Kupferrohr 22 mm", category: 5, unit: "METER", price: "16.80", quantity: "100", minimum: "12" },
  { name: "Elektro-Leerrohr M25", category: 5, unit: "METER", price: "2.95", quantity: "130", minimum: "18" },
  { name: "Baustellenkabel H07RN-F", category: 5, unit: "METER", price: "4.80", quantity: "110", minimum: "14" },
  { name: "Schutzbrille EN 166", category: 7, unit: "PIECE", price: "12.90", quantity: "70", minimum: "10" },
  { name: "Warnweste EN ISO 20471", category: 7, unit: "PIECE", price: "8.40", quantity: "70", minimum: "10" },
  { name: "Schutzhelm EN 397", category: 7, unit: "PIECE", price: "21.50", quantity: "3", minimum: "5" },
];

// First four orders have two deliveries; the remaining four have one. The 26
// receipt lines plus four received-transfer batches make exactly 30 batches.
export const orderLines = [
  [0, 1, 2, 3], [4, 5, 6, 7], [8, 9, 10, 11], [12, 13, 14, 15],
  [16, 17], [18, 19], [20, 21, 22], [23, 24, 0],
] as const;
export const orderSites = [0, 1, 2, 3, 4, 5, 0, 1] as const;
export const receiptLines = [
  [0, 1], [2, 3], [4, 5], [6, 7], [8, 9], [10, 11],
  [12, 13], [14, 15], [16, 17], [18, 19], [20, 21, 22], [23, 24, 0],
] as const;
export const receiptOrders = [0, 0, 1, 1, 2, 2, 3, 3, 4, 5, 6, 7] as const;

export const staff = [
  { name: "Lena Weber", email: "demo.admin@constructstock.example", role: "ADMIN", siteIndexes: [0, 1, 2, 3, 4, 5] },
  { name: "Jonas Richter", email: "demo.north@constructstock.example", role: "SITE_MANAGER", siteIndexes: [0, 1, 2] },
  { name: "Mira Hoffmann", email: "demo.south@constructstock.example", role: "SITE_MANAGER", siteIndexes: [3, 4, 5] },
  { name: "Tobias Krüger", email: "demo.store1@constructstock.example", role: "STOREKEEPER", siteIndexes: [0, 1, 2] },
  { name: "Sarah Neumann", email: "demo.store2@constructstock.example", role: "STOREKEEPER", siteIndexes: [3, 4, 5] },
] as const;
