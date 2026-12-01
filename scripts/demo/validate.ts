import path from "node:path";
import Decimal from "decimal.js";
import { getDashboard } from "@/modules/dashboard/services/dashboard-service";
import { getReport } from "@/modules/reports/services/report-service";
import type { CurrentIdentity } from "@/modules/auth/services/auth-service";
import { projects, sites as sitePlan } from "./data";
import { assert, closeDatabase, collectOwned, database, getManifest, objectId, resolveOwner, safeError, summarize } from "./shared";

const D = Decimal.clone({ precision: 80 });
const decimal = (value: unknown) => new D(String(value ?? "0"));
const targets: Record<string, number> = { users: 5, sites: 6, suppliers: 8, material_categories: 8, materials: 25, purchase_orders: 15, goods_receipts: 12, inventory_batches: 30, consumptions: 50, wastages: 20, transfers: 10 };

export async function validateDemo(owner: CurrentIdentity) {
  const manifest = await getManifest(owner);
  assert(manifest?.state === "READY", "No completed demo seed exists for this organization.");
  const db = await database(), organizationId = objectId(owner.context.organizationId);
  const owned = await collectOwned(owner);
  const count = summarize(owned);
  for (const [name, expected] of Object.entries(targets)) {
    assert((count[name] ?? 0) >= expected, `Expected at least ${expected} demo ${name}, found ${count[name] ?? 0}.`);
  }
  const siteIds = owned.sites.map(objectId), materialIds = owned.materials.map(objectId), supplierIds = owned.suppliers.map(objectId);
  const [sites, materials, suppliers, batches, balances, receipts, orders, movements, transfers, members] = await Promise.all([
    db.collection("sites").find({ organizationId, _id: { $in: siteIds } }).toArray(),
    db.collection("materials").find({ organizationId, _id: { $in: materialIds } }).toArray(),
    db.collection("suppliers").find({ organizationId, _id: { $in: supplierIds } }).toArray(),
    db.collection("inventory_batches").find({ organizationId, siteId: { $in: siteIds } }).toArray(),
    db.collection("inventory_balances").find({ organizationId, siteId: { $in: siteIds } }).toArray(),
    db.collection("goods_receipts").find({ organizationId, _id: { $in: owned.goods_receipts.map(objectId) } }).toArray(),
    db.collection("purchase_orders").find({ organizationId, _id: { $in: owned.purchase_orders.map(objectId) } }).toArray(),
    db.collection("inventory_transactions").find({ organizationId, siteId: { $in: siteIds } }).toArray(),
    db.collection("transfers").find({ organizationId, _id: { $in: owned.transfers.map(objectId) } }).toArray(),
    db.collection("organization_memberships").find({ organizationId, userId: { $in: owned.users.map(objectId) } }).toArray(),
  ]);
  const siteSet = new Set(sites.map((row) => String(row._id)));
  const materialSet = new Set(materials.map((row) => String(row._id)));
  const supplierSet = new Set(suppliers.map((row) => String(row._id)));
  const batchMap = new Map(batches.map((row) => [String(row._id), row]));
  const receiptMap = new Map(receipts.map((row) => [String(row._id), row]));
  const orderMap = new Map(orders.map((row) => [String(row._id), row]));
  const transferMap = new Map(transfers.map((row) => [String(row._id), row]));
  const balanceMap = new Map(balances.map((row) => [`${row.siteId}:${row.materialId}`, row]));
  const expectedRoles = new Set(["ADMIN", "SITE_MANAGER", "STOREKEEPER"]);
  assert(members.length >= 5 && members.every((row) => expectedRoles.has(String(row.role))), "Demo staff memberships are incomplete.");
  for (const site of sites) assert(site.organizationId.equals(organizationId), "Cross-tenant site reference detected.");
  for (const material of materials) assert(material.organizationId.equals(organizationId), "Cross-tenant material reference detected.");
  for (const supplier of suppliers) assert(supplier.organizationId.equals(organizationId), "Cross-tenant supplier reference detected.");
  for (const order of orders) {
    assert(siteSet.has(String(order.siteId)) && supplierSet.has(String(order.supplierId)), `Order ${order.poNumber} has an invalid tenant reference.`);
    for (const line of order.items) {
      assert(materialSet.has(String(line.materialId)), `Order ${order.poNumber} references another tenant's material.`);
      const received = receipts.filter((receipt) => String(receipt.purchaseOrderId) === String(order._id) && receipt.status === "CONFIRMED")
        .flatMap((receipt) => receipt.items).filter((item) => String(item.purchaseOrderItemId) === String(line._id))
        .reduce((sum, item) => sum.plus(decimal(item.quantityReceived)), new D(0));
      assert(received.eq(decimal(line.quantityReceived)), `Order ${order.poNumber} received quantity disagrees with receipts.`);
      assert(received.lte(decimal(line.quantityOrdered)), `Order ${order.poNumber} is over-received.`);
    }
  }
  for (const receipt of receipts) {
    assert(orderMap.has(String(receipt.purchaseOrderId)) && siteSet.has(String(receipt.siteId)), `Receipt ${receipt.receiptNumber} has invalid references.`);
    for (const item of receipt.items) assert(batchMap.has(String(item.batchId)), `Receipt ${receipt.receiptNumber} is missing a batch.`);
  }
  for (const transfer of transfers) assert(siteSet.has(String(transfer.sourceSiteId)) && siteSet.has(String(transfer.destinationSiteId)) && materialSet.has(String(transfer.materialId)), `Transfer ${transfer.transferNumber} has invalid references.`);
  for (const batch of batches) {
    assert(siteSet.has(String(batch.siteId)) && materialSet.has(String(batch.materialId)), `Batch ${batch.batchCode} has invalid references.`);
    if (batch.goodsReceiptId) assert(receiptMap.has(String(batch.goodsReceiptId)), `Batch ${batch.batchCode} has no receipt.`);
    if (batch.sourceTransferId) assert(transferMap.has(String(batch.sourceTransferId)), `Batch ${batch.batchCode} has no source transfer.`);
    const remaining = decimal(batch.remainingQuantity), reserved = decimal(batch.reservedQuantity);
    assert(remaining.gte(0) && reserved.gte(0) && reserved.lte(remaining), `Batch ${batch.batchCode} has invalid stock.`);
  }
  for (const balance of balances) {
    const scope = batches.filter((batch) => String(batch.siteId) === String(balance.siteId) && String(batch.materialId) === String(balance.materialId));
    const onHand = scope.reduce((sum, batch) => sum.plus(decimal(batch.remainingQuantity)), new D(0));
    const reserved = scope.reduce((sum, batch) => sum.plus(decimal(batch.reservedQuantity)), new D(0));
    assert(onHand.eq(decimal(balance.onHandQuantity)), `Balance ${balance._id} on-hand disagrees with batches.`);
    assert(reserved.eq(decimal(balance.reservedQuantity)), `Balance ${balance._id} reserved disagrees with batches.`);
    assert(onHand.minus(reserved).eq(decimal(balance.availableQuantity)), `Balance ${balance._id} available disagrees with batches.`);
    assert(decimal(balance.inventoryValue).gte(0), `Balance ${balance._id} has a negative value.`);
    const batchValue = scope.reduce((sum, batch) => sum.plus(decimal(batch.remainingQuantity).times(decimal(batch.unitCost)).toDecimalPlaces(2, D.ROUND_HALF_UP)), new D(0));
    assert(batchValue.eq(decimal(balance.inventoryValue)), `Balance ${balance._id} value disagrees with batch valuation.`);
  }
  for (const batch of batches) assert(balanceMap.has(`${batch.siteId}:${batch.materialId}`), `Batch ${batch.batchCode} has no balance.`);
  for (const movement of movements) {
    assert(siteSet.has(String(movement.siteId)) && materialSet.has(String(movement.materialId)), `Ledger ${movement._id} has invalid tenant references.`);
    if (movement.batchId) {
      const batch = batchMap.get(String(movement.batchId));
      assert(batch && String(batch.siteId) === String(movement.siteId) && String(batch.materialId) === String(movement.materialId), `Ledger ${movement._id} references the wrong batch.`);
    }
    const references: Record<string, Map<string, unknown>> = { GOODS_RECEIPT: receiptMap, TRANSFER: transferMap };
    if (references[String(movement.referenceType)]) assert(references[String(movement.referenceType)].has(String(movement.referenceId)), `Ledger ${movement._id} has a missing source.`);
  }
  const foreignReferences: Record<string, object> = {
    purchase_orders: { $or: [{ siteId: { $in: siteIds } }, { supplierId: { $in: supplierIds } }, { "items.materialId": { $in: materialIds } }] },
    goods_receipts: { siteId: { $in: siteIds } },
    inventory_batches: { $or: [{ siteId: { $in: siteIds } }, { materialId: { $in: materialIds } }] },
    inventory_balances: { $or: [{ siteId: { $in: siteIds } }, { materialId: { $in: materialIds } }] },
    inventory_transactions: { $or: [{ siteId: { $in: siteIds } }, { materialId: { $in: materialIds } }] },
    consumptions: { $or: [{ siteId: { $in: siteIds } }, { materialId: { $in: materialIds } }] },
    wastages: { $or: [{ siteId: { $in: siteIds } }, { materialId: { $in: materialIds } }] },
    transfers: { $or: [{ sourceSiteId: { $in: siteIds } }, { destinationSiteId: { $in: siteIds } }, { materialId: { $in: materialIds } }] },
  };
  for (const [name, filter] of Object.entries(foreignReferences)) {
    assert(await db.collection(name).countDocuments({ organizationId: { $ne: organizationId }, ...filter }) === 0, `Another tenant's ${name} references demo data.`);
  }
  const lastSixMonths = new Date(Date.UTC(manifest.anchor.getUTCFullYear(), manifest.anchor.getUTCMonth() - 5, 1)).toISOString().slice(0, 10);
  const throughSeedDate = manifest.anchor.toISOString().slice(0, 10);
  const [dashboard, inventoryReport, consumptionReport, wastageReport, purchaseReport] = await Promise.all([
    getDashboard(owner, {}), getReport(owner, "inventory", {}), getReport(owner, "consumption", { from: lastSixMonths, to: throughSeedDate }),
    getReport(owner, "wastage", { from: lastSixMonths, to: throughSeedDate }), getReport(owner, "purchases", { from: lastSixMonths, to: throughSeedDate }),
  ]);
  assert(inventoryReport.totalRows > 0 && consumptionReport.totalRows >= 50 && wastageReport.totalRows >= 20 && purchaseReport.totalRows > 0, "Demo reports are missing actual transactions.");
  assert(decimal(dashboard.metrics.inventoryValue).gt(0), "The dashboard has no inventory value.");
  const projectUsage = projects.map((project, index) => {
    const codes = new Set<string>(sitePlan.filter((site) => site.project === index).map((site) => site.code));
    const ids = new Set(sites.filter((site) => codes.has(String(site.code))).map((site) => String(site._id)));
    return { project, sites: ids.size, consumptionValue: consumptionsValueForSites(ids, owner, db) };
  });
  return { organizationId: owner.context.organizationId, state: manifest.state, counts: count, dashboard: { inventoryValue: dashboard.metrics.inventoryValue, activeSites: dashboard.metrics.activeSites, lowStock: dashboard.metrics.lowStockItems, outOfStock: dashboard.metrics.outOfStockItems }, reports: { inventoryRows: inventoryReport.totalRows, purchaseRows: purchaseReport.totalRows, consumptionRows: consumptionReport.totalRows, wastageRows: wastageReport.totalRows }, projects: await Promise.all(projectUsage.map(async ({ project, sites, consumptionValue }) => ({ project, sites, consumptionValue: await consumptionValue }))) };
}

async function consumptionsValueForSites(ids: Set<string>, owner: CurrentIdentity, db: Awaited<ReturnType<typeof database>>) {
  const rows = await db.collection("consumptions").find({ organizationId: objectId(owner.context.organizationId), siteId: { $in: [...ids].map(objectId) }, status: "CONFIRMED" }, { projection: { valueRemoved: 1 } }).toArray();
  return rows.reduce((sum, row) => sum.plus(decimal(row.valueRemoved)), new D(0)).toFixed(2);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  try {
    assert(process.argv.length === 2, "This command takes no options.");
    process.stdout.write(`${JSON.stringify(await validateDemo(await resolveOwner()), null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`Demo validation failed: ${safeError(error)}\n`);
    process.exitCode = 1;
  } finally { await closeDatabase(); }
}
