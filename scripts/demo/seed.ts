import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import mongoose from "mongoose";
import { AuditLog } from "@/modules/audit/models/audit-log";
import { recordAudit } from "@/modules/audit/services/record-audit";
import { Membership, User } from "@/modules/auth/models/identity";
import type { CurrentIdentity } from "@/modules/auth/services/auth-service";
import { hashPassword } from "@/modules/auth/services/security";
import { createConsumptionSchema } from "@/modules/consumption/schemas/consumption";
import { Consumption } from "@/modules/consumption/models/consumption";
import { createConsumption } from "@/modules/consumption/services/consumption-service";
import { createCategory } from "@/modules/materials/services/category-service";
import { createMaterialSchema } from "@/modules/materials/schemas/catalogue";
import { createMaterial } from "@/modules/materials/services/material-service";
import { Material } from "@/modules/materials/models/material";
import { MaterialCategory } from "@/modules/materials/models/category";
import { PurchaseOrder } from "@/modules/purchasing/models/purchase-order";
import { createPurchaseOrderSchema } from "@/modules/purchasing/schemas/purchase-order";
import { createPurchaseOrder, getPurchaseOrder, transitionPurchaseOrder } from "@/modules/purchasing/services/purchase-order-service";
import { GoodsReceipt } from "@/modules/receiving/models/goods-receipt";
import { createGoodsReceiptSchema } from "@/modules/receiving/schemas/goods-receipt";
import { createGoodsReceipt } from "@/modules/receiving/services/goods-receipt-service";
import { Site } from "@/modules/sites/models/site";
import { createSiteSchema } from "@/modules/sites/schemas/site";
import { createSite } from "@/modules/sites/services/site-service";
import { Supplier } from "@/modules/suppliers/models/supplier";
import { createSupplierSchema } from "@/modules/suppliers/schemas/supplier";
import { createSupplier } from "@/modules/suppliers/services/supplier-service";
import { createTransferSchema } from "@/modules/transfers/schemas/transfer";
import { Transfer } from "@/modules/transfers/models/transfer";
import { approveTransfer, closeTransfer, dispatchTransfer, receiveTransfer, requestTransfer } from "@/modules/transfers/services/transfer-service";
import { SiteAssignment } from "@/modules/users/models/site-assignment";
import { createWastageSchema } from "@/modules/wastage/schemas/wastage";
import { Wastage } from "@/modules/wastage/models/wastage";
import { createWastage } from "@/modules/wastage/services/wastage-service";
import { categories, demoKey, marker, materials, orderLines, orderSites, projects, receiptLines, receiptOrders, sites, staff, suppliers } from "./data";
import { assert, closeDatabase, countMarkerCollisions, database, finishManifest, getManifest, objectId, resolveOwner, safeError, staffIdentity, startManifest, summarize, type DemoManifest } from "./shared";

const credentialPath = () => path.resolve(process.env.DEMO_CREDENTIAL_FILE || path.join(process.cwd(), ".local", "demo-credentials.json"));
const code = (prefix: string, index: number) => `${prefix}-${String(index + 1).padStart(2, "0")}`;
const key = (kind: string, index: number) => `csdemo-v1-${kind}-${String(index + 1).padStart(3, "0")}`;

function dateForReceipt(anchor: Date, index: number): Date {
  const monthOffset = 5 - Math.floor(index / 2);
  if (monthOffset === 0) return new Date(anchor.getTime() - (11 - index) * 60 * 60 * 1000);
  return new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() - monthOffset, index % 2 === 0 ? 6 : 19, 10));
}

function dateForActivity(receivedAt: Date, anchor: Date, index: number): Date {
  const span = Math.max(60_000, anchor.getTime() - receivedAt.getTime());
  return new Date(receivedAt.getTime() + Math.floor(span * ((index % 5) + 1) / 6));
}

async function backdateReference(organizationId: mongoose.Types.ObjectId, type: string, id: string, at: Date) {
  const db = await database();
  await Promise.all([
    db.collection("inventory_transactions").updateMany({ organizationId, referenceType: type, referenceId: objectId(id) }, { $set: { createdAt: at } }),
    AuditLog.updateMany({ organizationId, entityId: id }, { $set: { createdAt: at } }),
  ]);
}

async function credentials(): Promise<Record<string, string>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(credentialPath(), "utf8"));
    assert(parsed && typeof parsed === "object", "The demo credential file is invalid.");
    const data = parsed as Record<string, unknown>;
    for (const entry of staff) assert(typeof data[entry.email] === "string", "The demo credential file is incomplete.");
    return data as Record<string, string>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const passwords = Object.fromEntries(staff.map((entry) => [entry.email, randomBytes(18).toString("base64url")]));
    await mkdir(path.dirname(credentialPath()), { recursive: true });
    await writeFile(credentialPath(), `${JSON.stringify(passwords, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    return passwords;
  }
}

async function ensureStaff(owner: CurrentIdentity, siteIds: string[]) {
  const passwords = await credentials();
  const organizationId = objectId(owner.context.organizationId), actorUserId = objectId(owner.context.userId);
  await Promise.all([User.init(), Membership.init(), SiteAssignment.init(), AuditLog.init()]);
  for (const entry of staff) {
    let user = await User.findOne({ email: entry.email });
    if (!user) {
      const passwordHash = await hashPassword(passwords[entry.email]);
      const userId = new mongoose.Types.ObjectId();
      await mongoose.connection.transaction(async (session) => {
        await User.create([{ _id: userId, name: entry.name, email: entry.email, passwordHash }], { session });
        await Membership.create([{ organizationId, userId, role: entry.role, status: "ACTIVE" }], { session });
        await recordAudit({ organizationId, actorUserId, action: "demo.member_provisioned", entityType: "user", entityId: userId.toString() }, session);
      });
      user = await User.findById(userId);
    }
    assert(user && user.status === "ACTIVE" && user.deletedAt === null, `Demo staff ${entry.email} is not active.`);
    const membership = await Membership.findOne({ organizationId, userId: user._id });
    assert(membership && membership.role === entry.role && membership.status === "ACTIVE", `Demo staff ${entry.email} has an unexpected membership.`);
    for (const index of entry.siteIndexes) {
      const siteId = objectId(siteIds[index]);
      await SiteAssignment.updateOne({ organizationId, userId: user._id, siteId }, { $setOnInsert: { organizationId, userId: user._id, siteId, assignedBy: actorUserId, assignedAt: new Date(), revokedAt: null } }, { upsert: true });
    }
  }
}

async function ensureMasterData(owner: CurrentIdentity) {
  const organizationId = objectId(owner.context.organizationId);
  const siteIds: string[] = [];
  for (const entry of sites) {
    const existing = await Site.findOne({ organizationId, code: entry.code });
    if (existing) { assert(existing.status === "ACTIVE" && !existing.deletedAt, `Demo site ${entry.code} was changed.`); siteIds.push(existing._id.toString()); continue; }
    const view = await createSite(owner, createSiteSchema.parse({ code: entry.code, name: entry.name, description: `${demoKey} · ${projects[entry.project]} · Fictional construction project`, location: { address: entry.address, city: entry.city, state: entry.city === "Hamburg" ? "Hamburg" : entry.city === "München" ? "Bayern" : entry.city === "Köln" ? "Nordrhein-Westfalen" : "Niedersachsen", country: "Deutschland" }, status: "ACTIVE", startDate: new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 6, 1)).toISOString().slice(0, 10), expectedCompletionDate: new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 8, 1)).toISOString().slice(0, 10), budget: "1800000.00" }));
    siteIds.push(view.id);
  }
  await ensureStaff(owner, siteIds);
  const admin = await staffIdentity(owner, staff[0].email);
  const supplierIds: string[] = [];
  for (const [index, entry] of suppliers.entries()) {
    const supplierCode = code("CSP", index);
    const existing = await Supplier.findOne({ organizationId, code: supplierCode });
    if (existing) { assert(existing.status === "ACTIVE" && !existing.deletedAt, `Demo supplier ${supplierCode} was changed.`); supplierIds.push(existing._id.toString()); continue; }
    const view = await createSupplier(admin, createSupplierSchema.parse({ code: supplierCode, name: entry.name, address: { line1: "Musterstraße 12", city: entry.city, state: "Deutschland", postalCode: entry.postalCode, country: "Deutschland" }, paymentTerms: "30 Tage netto" }));
    supplierIds.push(view.id);
  }
  const categoryIds: string[] = [];
  for (const entry of categories) {
    const name = `Demo · ${entry}`;
    const existing = await MaterialCategory.findOne({ organizationId, name });
    if (existing) { assert(existing.status === "ACTIVE" && !existing.deletedAt, `Demo category ${name} was changed.`); categoryIds.push(existing._id.toString()); continue; }
    categoryIds.push((await createCategory(admin, { name, description: `${demoKey} · Fictional catalogue category` })).id);
  }
  const materialIds: string[] = [];
  for (const [index, entry] of materials.entries()) {
    const materialCode = code("CSM", index);
    const existing = await Material.findOne({ organizationId, code: materialCode });
    if (existing) { assert(existing.status === "ACTIVE" && !existing.deletedAt && existing.unit === entry.unit, `Demo material ${materialCode} was changed.`); materialIds.push(existing._id.toString()); continue; }
    const view = await createMaterial(admin, createMaterialSchema.parse({ code: materialCode, name: entry.name, description: `${demoKey} · Fictional construction material`, categoryId: categoryIds[entry.category], unit: entry.unit, minimumStockLevel: entry.minimum, defaultReorderQuantity: entry.quantity }));
    materialIds.push(view.id);
  }
  return { siteIds, supplierIds, materialIds };
}

async function ensureOrders(owner: CurrentIdentity, manifest: DemoManifest, siteIds: string[], supplierIds: string[], materialIds: string[]) {
  const organizationId = objectId(owner.context.organizationId);
  const admin = await staffIdentity(owner, staff[0].email);
  const orderIds: string[] = [];
  for (let index = 0; index < 15; index++) {
    const siteIndex = index < 8 ? orderSites[index] : index % sites.length;
    const lineIndexes = index < 8 ? [...orderLines[index]] : [(index * 3) % materials.length, (index * 3 + 1) % materials.length];
    const notes = `${marker("PO", index)} Fictional supplier order for ${sites[siteIndex].name}`;
    let existing = await PurchaseOrder.findOne({ organizationId, notes });
    if (!existing) {
      const view = await createPurchaseOrder(owner, createPurchaseOrderSchema.parse({ siteId: siteIds[siteIndex], supplierId: supplierIds[index % supplierIds.length], expectedDeliveryDate: new Date(manifest.anchor.getTime() + 7 * 86_400_000).toISOString().slice(0, 10), notes, items: lineIndexes.map((materialIndex, lineIndex) => ({ materialId: materialIds[materialIndex], quantityOrdered: index < 8 ? index % 2 === 1 && lineIndex === 0 ? String(Number(materials[materialIndex].quantity) * 2) : materials[materialIndex].quantity : "40", unitPrice: materials[materialIndex].price, taxRate: "19" })) }));
      existing = await PurchaseOrder.findById(view.id);
    }
    assert(existing, `Demo order ${index + 1} could not be loaded.`);
    const desired = index < 8 ? "ORDERED" : (["DRAFT", "PENDING_APPROVAL", "APPROVED", "REJECTED", "CANCELLED", "ORDERED", "PENDING_APPROVAL"] as const)[index - 8];
    let current = existing.status;
    if (current === "DRAFT" && desired !== "DRAFT") current = (await transitionPurchaseOrder(owner, existing._id.toString(), "submit")).status;
    if (current === "PENDING_APPROVAL" && !["PENDING_APPROVAL", "REJECTED"].includes(desired)) current = (await transitionPurchaseOrder(admin, existing._id.toString(), "approve")).status;
    if (current === "PENDING_APPROVAL" && desired === "REJECTED") current = (await transitionPurchaseOrder(admin, existing._id.toString(), "reject", "Supplier allocation was not approved for this phase.")).status;
    if (current === "APPROVED" && ["ORDERED", "CANCELLED"].includes(desired)) current = (await transitionPurchaseOrder(admin, existing._id.toString(), desired === "ORDERED" ? "mark-ordered" : "cancel", "Scope changed before ordering; this example is cancelled.")).status;
    if (index < 8 && current === "ORDERED") {
      const firstReceipt = receiptOrders.findIndex((value) => value === index);
      const orderedAt = new Date(dateForReceipt(manifest.anchor, firstReceipt).getTime() - 3 * 86_400_000);
      await PurchaseOrder.collection.updateOne({ _id: existing._id, organizationId }, { $set: { orderedAt } });
      await AuditLog.updateMany({ organizationId, entityType: "purchase_order", entityId: existing._id.toString() }, { $set: { createdAt: orderedAt } });
    }
    orderIds.push(existing._id.toString());
  }
  return orderIds;
}

type LineEntry = { materialIndex: number; siteIndex: number; receiptIndex: number };

async function ensureReceipts(owner: CurrentIdentity, manifest: DemoManifest, siteIds: string[], orderIds: string[], materialIds: string[]) {
  const organizationId = objectId(owner.context.organizationId);
  const keepers = [await staffIdentity(owner, staff[3].email), await staffIdentity(owner, staff[4].email)];
  const entries: LineEntry[] = [];
  for (let index = 0; index < receiptLines.length; index++) {
    const orderIndex = receiptOrders[index], siteIndex = orderSites[orderIndex];
    const materialIndexes = receiptLines[index];
    for (const materialIndex of materialIndexes) entries.push({ materialIndex, siteIndex, receiptIndex: index });
    const invoiceNumber = `CSDEMO-INV-${String(index + 1).padStart(2, "0")}`;
    const priorReceipt = await GoodsReceipt.findOne({ organizationId, invoiceNumber }).select("_id");
    if (priorReceipt) { await backdateReference(organizationId, "GOODS_RECEIPT", priorReceipt._id.toString(), dateForReceipt(manifest.anchor, index)); continue; }
    const order = await getPurchaseOrder(owner, orderIds[orderIndex]);
    const input = createGoodsReceiptSchema.parse({ purchaseOrderId: order.id, receivedAt: dateForReceipt(manifest.anchor, index).toISOString(), invoiceNumber, deliveryChallanNumber: `CSDEMO-LS-${String(index + 1).padStart(2, "0")}`, notes: `${marker("GRN", index)} Fictional delivery; no attachments`, attachmentIds: [], items: materialIndexes.map((materialIndex) => ({ purchaseOrderItemId: order.items.find((line) => line.material.id === materialIds[materialIndex])?.id, materialId: materialIds[materialIndex], quantityReceived: materials[materialIndex].quantity, supplierBatchNumber: `DEMO-BATCH-${String(index + 1).padStart(2, "0")}-${String(materialIndex + 1).padStart(2, "0")}`, unitCost: materials[materialIndex].price })) });
    const actor = keepers[siteIndex < 3 ? 0 : 1];
    const result = await createGoodsReceipt(actor, input, key("grn", index));
    await backdateReference(organizationId, "GOODS_RECEIPT", result.id, dateForReceipt(manifest.anchor, index));
  }
  assert(entries.length === 26, "The demo receipt plan must produce 26 receipt batches.");
  return entries;
}

async function ensureUsage(owner: CurrentIdentity, manifest: DemoManifest, siteIds: string[], materialIds: string[], entries: LineEntry[]) {
  const organizationId = objectId(owner.context.organizationId);
  const keepers = [await staffIdentity(owner, staff[3].email), await staffIdentity(owner, staff[4].email)];
  const generic = entries.filter((entry) => entry.materialIndex !== 24);
  for (let index = 0; index < 50; index++) {
    const entry = index === 49 ? entries.find((item) => item.materialIndex === 24)! : generic[index % generic.length];
    const remarks = marker("CON", index);
    const priorConsumption = await Consumption.findOne({ organizationId, remarks }).select("_id");
    if (priorConsumption) { await backdateReference(organizationId, "CONSUMPTION", priorConsumption._id.toString(), dateForActivity(dateForReceipt(manifest.anchor, entry.receiptIndex), manifest.anchor, index)); continue; }
    const actor = keepers[entry.siteIndex < 3 ? 0 : 1];
    const at = dateForActivity(dateForReceipt(manifest.anchor, entry.receiptIndex), manifest.anchor, index);
    const result = await createConsumption(actor, createConsumptionSchema.parse({ siteId: siteIds[entry.siteIndex], materialId: materialIds[entry.materialIndex], quantity: index === 49 ? "2" : "2", issuedAt: at.toISOString(), activity: ["Rohbau", "Fundament", "Technischer Ausbau", "Innenausbau"][index % 4], issuedTo: ["Kolonne A", "Kolonne B", "Montageteam C"][index % 3], contractor: "Musterbau Projekt GmbH", remarks, allocationMethod: "FIFO" }), key("con", index));
    await backdateReference(organizationId, "CONSUMPTION", result.id, at);
  }
  for (let index = 0; index < 20; index++) {
    const entry = index === 19 ? entries.find((item) => item.materialIndex === 24)! : generic[(index * 3 + 5) % generic.length];
    const notes = marker("WAS", index);
    const priorWastage = await Wastage.findOne({ organizationId, notes }).select("_id");
    if (priorWastage) { await backdateReference(organizationId, "WASTAGE", priorWastage._id.toString(), dateForActivity(dateForReceipt(manifest.anchor, entry.receiptIndex), manifest.anchor, index + 2)); continue; }
    const actor = keepers[entry.siteIndex < 3 ? 0 : 1];
    const at = dateForActivity(dateForReceipt(manifest.anchor, entry.receiptIndex), manifest.anchor, index + 2);
    const result = await createWastage(actor, createWastageSchema.parse({ siteId: siteIds[entry.siteIndex], materialId: materialIds[entry.materialIndex], quantity: "1", wastedAt: at.toISOString(), reason: ["BREAKAGE", "DAMAGE", "STORAGE", "WEATHER"][index % 4], activity: "Material handling", notes, allocationMethod: "FIFO", attachmentIds: [] }), key("was", index));
    await backdateReference(organizationId, "WASTAGE", result.id, at);
  }
}

async function ensureTransfers(owner: CurrentIdentity, siteIds: string[], materialIds: string[]) {
  const organizationId = objectId(owner.context.organizationId);
  const managers = [await staffIdentity(owner, staff[1].email), await staffIdentity(owner, staff[2].email)];
  const keepers = [await staffIdentity(owner, staff[3].email), await staffIdentity(owner, staff[4].email)];
  const admin = await staffIdentity(owner, staff[0].email);
  const sourceMaterials = [0, 4, 8, 12, 16, 18];
  const desired = ["RECEIVED", "RECEIVED", "RECEIVED", "RECEIVED", "DISPATCHED", "DISPATCHED", "APPROVED", "REQUESTED", "REJECTED", "CANCELLED"] as const;
  for (let index = 0; index < desired.length; index++) {
    const source = index % 6, destination = (source + 1) % 6;
    const notes = marker("TRF", index);
    let record = await Transfer.findOne({ organizationId, notes });
    if (!record) {
      const actor = managers[source < 3 ? 0 : 1];
      const result = await requestTransfer(actor, createTransferSchema.parse({ sourceSiteId: siteIds[source], destinationSiteId: siteIds[destination], materialId: materialIds[sourceMaterials[source]], quantity: "3", reason: "SURPLUS_REALLOCATION", purpose: "Move surplus materials between active project sites", notes }), key("trf-request", index));
      record = await Transfer.findById(result.id);
    }
    assert(record, `Demo transfer ${index + 1} could not be loaded.`);
    const transferId = record._id.toString();
    let status = record.status;
    if (status === "REQUESTED" && desired[index] === "REJECTED") status = (await closeTransfer(admin, transferId, "reject", "Rescheduled material allocation for this demo project.", key("trf-reject", index))).status;
    if (status === "REQUESTED" && desired[index] === "CANCELLED") status = (await closeTransfer(managers[source < 3 ? 0 : 1], transferId, "cancel", "Destination schedule changed before approval.", key("trf-cancel", index))).status;
    if (status === "REQUESTED" && !["REQUESTED", "REJECTED", "CANCELLED"].includes(desired[index])) status = (await approveTransfer(admin, transferId, key("trf-approve", index))).status;
    if (status === "APPROVED" && ["DISPATCHED", "RECEIVED"].includes(desired[index])) status = (await dispatchTransfer(keepers[source < 3 ? 0 : 1], transferId, key("trf-dispatch", index))).status;
    if (status === "DISPATCHED" && desired[index] === "RECEIVED") status = (await receiveTransfer(keepers[destination < 3 ? 0 : 1], transferId, key("trf-receive", index))).status;
    assert(status === desired[index], `Demo transfer ${index + 1} reached ${status}, expected ${desired[index]}.`);
  }
}

export async function seedDemo(owner: CurrentIdentity, options: { dryRun?: boolean } = {}) {
  const existing = await getManifest(owner);
  if (options.dryRun) {
    const collisions = await countMarkerCollisions(owner);
    return { organizationId: owner.context.organizationId, organization: owner.organization.name, state: existing?.state ?? "NOT_SEEDED", collisions, planned: { users: 6, projects: 4, sites: 6, suppliers: 8, materials: 25, purchase_orders: 15, goods_receipts: 12, inventory_batches: 30, consumptions: 50, wastages: 20, transfers: 10 } };
  }
  if (existing?.state === "READY") return { organizationId: owner.context.organizationId, organization: owner.organization.name, state: "READY", counts: summarize(existing.owned), credentialsFile: credentialPath() };
  if (!existing) {
    const collisions = await countMarkerCollisions(owner);
    assert(Object.values(collisions).every((count) => count === 0), "Demo markers already exist without a manifest. No data was changed; inspect those records before seeding.");
  }
  const manifest = existing ?? await startManifest(owner);
  assert(manifest.ownerUserId.toString() === owner.context.userId, "The demo manifest belongs to a different owner.");
  const { siteIds, supplierIds, materialIds } = await ensureMasterData(owner);
  const orderIds = await ensureOrders(owner, manifest, siteIds, supplierIds, materialIds);
  const entries = await ensureReceipts(owner, manifest, siteIds, orderIds, materialIds);
  await ensureUsage(owner, manifest, siteIds, materialIds, entries);
  await ensureTransfers(owner, siteIds, materialIds);
  const completed = await finishManifest(owner);
  return { organizationId: owner.context.organizationId, organization: owner.organization.name, state: completed.state, counts: summarize(completed.owned), credentialsFile: credentialPath() };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  try {
    const dryRun = process.argv.slice(2).includes("--dry-run");
    const unknown = process.argv.slice(2).filter((value) => value !== "--dry-run");
    assert(unknown.length === 0, `Unknown options: ${unknown.join(", ")}`);
    const owner = await resolveOwner();
    const result = await seedDemo(owner, { dryRun });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`Demo seed failed: ${safeError(error)}\n`);
    process.exitCode = 1;
  } finally { await closeDatabase(); }
}
