import { createHash } from "node:crypto";
import mongoose from "mongoose";
import type { CurrentIdentity } from "@/modules/auth/services/auth-service";
import { permissionsForRole } from "@/modules/auth/services/auth-service";
import { Membership, Organization, User } from "@/modules/auth/models/identity";
import { SiteAssignment } from "@/modules/users/models/site-assignment";
import { connectToDatabase } from "@/server/db/connect";
import type { OrganizationRole } from "@/server/auth/session-context";
import { categories, demoKey, materials, sites, staff, suppliers } from "./data";

export const collectionName = "demo_seed_manifests";
export const demoEmail = process.env.DEMO_ADMIN_EMAIL?.trim().toLowerCase() || "admin@gmail.com";
export const objectId = (id: string) => new mongoose.Types.ObjectId(id);
export const idString = (value: unknown) => String(value);
export function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export type Owned = Record<string, string[]>;
export type DemoManifest = {
  _id: mongoose.Types.ObjectId;
  organizationId: mongoose.Types.ObjectId;
  ownerUserId: mongoose.Types.ObjectId;
  version: 1;
  state: "SEEDING" | "READY";
  anchor: Date;
  owned: Owned;
  hashes: Record<string, Record<string, string>>;
  createdAt: Date;
  updatedAt: Date;
};

export const manifestId = (organizationId: string) => new mongoose.Types.ObjectId(createHash("sha256").update(`${demoKey}:${organizationId}`).digest("hex").slice(0, 24));

export async function database() {
  await connectToDatabase();
  assert(mongoose.connection.db, "MongoDB connection is unavailable.");
  return mongoose.connection.db;
}

export async function resolveOwner(): Promise<CurrentIdentity> {
  await database();
  const user = await User.findOne({ email: demoEmail, status: "ACTIVE", deletedAt: null });
  assert(user, `Active demo administrator ${demoEmail} was not found.`);
  const memberships = await Membership.find({ userId: user._id, role: "OWNER", status: "ACTIVE" });
  const selected = process.env.DEMO_ORG_ID?.trim();
  if (selected) assert(mongoose.isValidObjectId(selected), "DEMO_ORG_ID must be a MongoDB ObjectId.");
  const matching = selected ? memberships.filter((item) => item.organizationId.toString() === selected.toLowerCase()) : memberships;
  assert(matching.length === 1, "The administrator must own exactly one matching active organization. Set DEMO_ORG_ID if needed.");
  const membership = matching[0];
  const organization = await Organization.findOne({ _id: membership.organizationId, status: "ACTIVE", deletedAt: null });
  assert(organization, "The selected organization is not active.");
  assert(organization.currencyCode === "EUR", "Demo data requires an existing EUR organization; currency is never changed by the seed.");
  return identityFor(user, organization, membership, []);
}

export function identityFor(
  user: { _id: mongoose.Types.ObjectId; name: string; email: string },
  organization: { _id: mongoose.Types.ObjectId; name: string; currencyCode: string },
  membership: { _id: mongoose.Types.ObjectId; role: string },
  assignedSiteIds: string[],
): CurrentIdentity {
  const role = membership.role as OrganizationRole;
  assert(["OWNER", "ADMIN", "SITE_MANAGER", "STOREKEEPER"].includes(role), "Unsupported demo user role.");
  const id = user._id.toString(), orgId = organization._id.toString(), membershipId = membership._id.toString();
  return {
    context: { sessionId: `demo-seed-${id}`, userId: id, organizationId: orgId, membershipId, role, assignedSiteIds },
    user: { id, name: user.name, email: user.email },
    organization: { id: orgId, name: organization.name, currencyCode: organization.currencyCode },
    membership: { id: membershipId, role, permissions: permissionsForRole(role) },
    siteAssignments: assignedSiteIds,
  };
}

export async function staffIdentity(owner: CurrentIdentity, email: string): Promise<CurrentIdentity> {
  const orgId = objectId(owner.context.organizationId);
  const [user, organization] = await Promise.all([
    User.findOne({ email, status: "ACTIVE", deletedAt: null }),
    Organization.findById(orgId),
  ]);
  assert(user && organization, `Seeded staff account ${email} is unavailable.`);
  const membership = await Membership.findOne({ organizationId: orgId, userId: user._id, status: "ACTIVE" });
  assert(membership, `Seeded staff membership ${email} is unavailable.`);
  const assignments = await SiteAssignment.find({ organizationId: orgId, userId: user._id, revokedAt: null }).select("siteId");
  return identityFor(user, organization, membership, assignments.map((assignment) => assignment.siteId.toString()));
}

export async function getManifest(owner: CurrentIdentity): Promise<DemoManifest | null> {
  const db = await database();
  return db.collection<DemoManifest>(collectionName).findOne({ _id: manifestId(owner.context.organizationId), organizationId: objectId(owner.context.organizationId) });
}

export async function startManifest(owner: CurrentIdentity): Promise<DemoManifest> {
  const db = await database();
  const now = new Date();
  const doc: DemoManifest = { _id: manifestId(owner.context.organizationId), organizationId: objectId(owner.context.organizationId), ownerUserId: objectId(owner.context.userId), version: 1, state: "SEEDING", anchor: now, owned: {}, hashes: {}, createdAt: now, updatedAt: now };
  await db.collection<DemoManifest>(collectionName).insertOne(doc);
  return doc;
}

export async function countMarkerCollisions(owner: CurrentIdentity): Promise<Record<string, number>> {
  const db = await database(), organizationId = objectId(owner.context.organizationId);
  const checks: Record<string, object> = {
    sites: { organizationId, code: { $in: sites.map((_, index) => `CSD-${String(index + 1).padStart(2, "0")}`) } },
    suppliers: { organizationId, code: { $in: suppliers.map((_, index) => `CSP-${String(index + 1).padStart(2, "0")}`) } },
    materials: { organizationId, code: { $in: materials.map((_, index) => `CSM-${String(index + 1).padStart(2, "0")}`) } },
    material_categories: { organizationId, name: { $in: categories.map((name) => `Demo · ${name}`) } },
    purchase_orders: { organizationId, notes: { $regex: `^\\[${demoKey}:PO-` } },
    goods_receipts: { organizationId, invoiceNumber: { $regex: "^CSDEMO-INV-" } },
    consumptions: { organizationId, remarks: { $regex: `^\\[${demoKey}:CON-` } },
    wastages: { organizationId, notes: { $regex: `^\\[${demoKey}:WAS-` } },
    transfers: { organizationId, notes: { $regex: `^\\[${demoKey}:TRF-` } },
    users: { email: { $in: staff.map((entry) => entry.email) } },
  };
  const results: Record<string, number> = {};
  for (const [name, filter] of Object.entries(checks)) results[name] = await db.collection(name).countDocuments(filter);
  return results;
}

const ownedCollections = [
  "users", "organization_memberships", "site_assignments", "sites", "suppliers", "material_categories", "materials",
  "purchase_orders", "goods_receipts", "inventory_batches", "inventory_balances", "inventory_transactions",
  "consumptions", "wastages", "transfers", "alerts", "audit_logs", "idempotency_keys",
] as const;

export async function collectOwned(owner: CurrentIdentity): Promise<Owned> {
  const db = await database(), organizationId = objectId(owner.context.organizationId);
  const ids = async (name: string, filter: object) => (await db.collection(name).find(filter, { projection: { _id: 1 } }).toArray()).map((row) => idString(row._id)).sort();
  const result: Owned = Object.fromEntries(ownedCollections.map((name) => [name, []]));
  result.users = await ids("users", { email: { $in: staff.map((entry) => entry.email) } });
  const userIds = result.users.map(objectId);
  result.organization_memberships = await ids("organization_memberships", { organizationId, userId: { $in: userIds } });
  result.site_assignments = await ids("site_assignments", { organizationId, userId: { $in: userIds } });
  result.sites = await ids("sites", { organizationId, code: { $in: sites.map((entry) => entry.code) } });
  result.suppliers = await ids("suppliers", { organizationId, code: { $in: suppliers.map((_, index) => `CSP-${String(index + 1).padStart(2, "0")}`) } });
  result.material_categories = await ids("material_categories", { organizationId, name: { $in: categories.map((name) => `Demo · ${name}`) } });
  result.materials = await ids("materials", { organizationId, code: { $in: materials.map((_, index) => `CSM-${String(index + 1).padStart(2, "0")}`) } });
  result.purchase_orders = await ids("purchase_orders", { organizationId, notes: { $regex: `^\\[${demoKey}:PO-` } });
  result.goods_receipts = await ids("goods_receipts", { organizationId, invoiceNumber: { $regex: "^CSDEMO-INV-" } });
  result.consumptions = await ids("consumptions", { organizationId, remarks: { $regex: `^\\[${demoKey}:CON-` } });
  result.wastages = await ids("wastages", { organizationId, notes: { $regex: `^\\[${demoKey}:WAS-` } });
  result.transfers = await ids("transfers", { organizationId, notes: { $regex: `^\\[${demoKey}:TRF-` } });
  const siteIds = result.sites.map(objectId), receiptIds = result.goods_receipts.map(objectId), transferIds = result.transfers.map(objectId);
  result.inventory_batches = await ids("inventory_batches", { organizationId, $or: [{ goodsReceiptId: { $in: receiptIds } }, { sourceTransferId: { $in: transferIds } }] });
  result.inventory_balances = await ids("inventory_balances", { organizationId, siteId: { $in: siteIds } });
  result.inventory_transactions = await ids("inventory_transactions", { organizationId, siteId: { $in: siteIds } });
  result.alerts = await ids("alerts", { organizationId, siteId: { $in: siteIds } });
  const entityIds = [result.sites, result.suppliers, result.material_categories, result.materials, result.purchase_orders, result.goods_receipts, result.consumptions, result.wastages, result.transfers, result.users].flat();
  result.audit_logs = await ids("audit_logs", { organizationId, entityId: { $in: entityIds } });
  result.idempotency_keys = await ids("idempotency_keys", { organizationId, key: { $regex: "^csdemo-v1-" } });
  return result;
}

function normalized(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (value instanceof mongoose.Types.ObjectId || value instanceof mongoose.Types.Decimal128) return value.toString();
  if (Array.isArray(value)) return value.map(normalized);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, part]) => [key, normalized(part)]));
  return value;
}

export async function snapshotHashes(owned: Owned): Promise<Record<string, Record<string, string>>> {
  const db = await database();
  const hashes: Record<string, Record<string, string>> = {};
  for (const [name, values] of Object.entries(owned)) {
    if (name === "idempotency_keys") continue; // TTL can remove these independently.
    const docs = await db.collection(name).find({ _id: { $in: values.map(objectId) } }).sort({ _id: 1 }).toArray();
    hashes[name] = Object.fromEntries(docs.map((doc) => [idString(doc._id), createHash("sha256").update(JSON.stringify(normalized(doc))).digest("hex")]));
  }
  return hashes;
}

export async function validateSnapshot(owner: CurrentIdentity, manifest: DemoManifest): Promise<void> {
  const actual = await collectOwned(owner);
  for (const [name, ids] of Object.entries(manifest.owned)) {
    if (name === "idempotency_keys") continue;
    assert(JSON.stringify(actual[name] ?? []) === JSON.stringify(ids), `Demo ${name} changed since seeding; reset is unsafe.`);
  }
  const hashes = await snapshotHashes(manifest.owned);
  assert(JSON.stringify(hashes) === JSON.stringify(manifest.hashes), "Demo records were edited since seeding; reset is unsafe.");
  const db = await database(), organizationId = objectId(owner.context.organizationId);
  const siteIds = manifest.owned.sites.map(objectId), userIds = manifest.owned.users.map(objectId);
  const materialIds = manifest.owned.materials.map(objectId), supplierIds = manifest.owned.suppliers.map(objectId), categoryIds = manifest.owned.material_categories.map(objectId);
  const [files, invitations, otherMemberships, otherAssignments] = await Promise.all([
    db.collection("file_attachments").countDocuments({ organizationId, siteId: { $in: siteIds } }),
    db.collection("user_invitations").countDocuments({ organizationId, email: { $in: staff.map((entry) => entry.email) } }),
    db.collection("organization_memberships").countDocuments({ organizationId: { $ne: organizationId }, userId: { $in: userIds } }),
    db.collection("site_assignments").countDocuments({ organizationId: { $ne: organizationId }, userId: { $in: userIds } }),
  ]);
  assert(files === 0 && invitations === 0 && otherMemberships === 0 && otherAssignments === 0, "Demo attachments, invitations, or other organization memberships exist; reset is unsafe.");
  const foreignSessions = await db.collection("sessions").countDocuments({ userId: { $in: userIds }, activeOrganizationId: { $ne: organizationId } });
  assert(foreignSessions === 0, "A demo account has a session in another organization; reset is unsafe.");
  const linked: Record<string, object> = {
    purchase_orders: { $or: [{ siteId: { $in: siteIds } }, { supplierId: { $in: supplierIds } }, { "items.materialId": { $in: materialIds } }] },
    goods_receipts: { siteId: { $in: siteIds } },
    consumptions: { $or: [{ siteId: { $in: siteIds } }, { materialId: { $in: materialIds } }] },
    wastages: { $or: [{ siteId: { $in: siteIds } }, { materialId: { $in: materialIds } }] },
    transfers: { $or: [{ sourceSiteId: { $in: siteIds } }, { destinationSiteId: { $in: siteIds } }, { materialId: { $in: materialIds } }] },
    inventory_batches: { $or: [{ siteId: { $in: siteIds } }, { materialId: { $in: materialIds } }] },
    inventory_balances: { $or: [{ siteId: { $in: siteIds } }, { materialId: { $in: materialIds } }] },
    inventory_transactions: { $or: [{ siteId: { $in: siteIds } }, { materialId: { $in: materialIds } }] },
    alerts: { $or: [{ siteId: { $in: siteIds } }, { materialId: { $in: materialIds } }] },
    site_assignments: { $or: [{ siteId: { $in: siteIds } }, { userId: { $in: userIds } }] },
    materials: { categoryId: { $in: categoryIds } },
    organization_memberships: { userId: { $in: userIds } },
  };
  for (const [name, filter] of Object.entries(linked)) {
    const rows = await db.collection(name).find({ organizationId, ...filter }, { projection: { _id: 1 } }).toArray();
    const known = new Set(manifest.owned[name]);
    assert(rows.every((row) => known.has(String(row._id))), `Other ${name} reference demo records; reset is unsafe.`);
  }
  const staffAudits = await db.collection("audit_logs").find({ organizationId, actorUserId: { $in: userIds } }, { projection: { _id: 1, action: 1, entityType: 1 } }).toArray();
  const knownAudits = new Set(manifest.owned.audit_logs);
  assert(staffAudits.every((row) => knownAudits.has(String(row._id)) || row.action === "auth.login" && row.entityType === "session"), "Demo staff performed other new actions; reset is unsafe.");
}

export async function finishManifest(owner: CurrentIdentity): Promise<DemoManifest> {
  const db = await database(), owned = await collectOwned(owner);
  const hashes = await snapshotHashes(owned);
  const result = await db.collection<DemoManifest>(collectionName).findOneAndUpdate(
    { _id: manifestId(owner.context.organizationId), state: "SEEDING" },
    { $set: { state: "READY", owned, hashes, updatedAt: new Date() } },
    { returnDocument: "after" },
  );
  assert(result, "Demo manifest could not be finalized.");
  return result;
}

export function summarize(owned: Owned) {
  return Object.fromEntries(Object.entries(owned).map(([name, ids]) => [name, ids.length]));
}

export function safeError(error: unknown): string {
  let message = error instanceof Error ? error.message : "unknown error";
  for (const secret of [process.env.MONGODB_URI, process.env.TOKEN_PEPPER, process.env.BLOB_READ_WRITE_TOKEN, process.env.RESEND_API_KEY]) {
    if (secret) message = message.replaceAll(secret, "[redacted]");
  }
  return message.replace(/mongodb(?:\+srv)?:\/\/[^\s]+/gi, "[redacted MongoDB URI]");
}

export async function closeDatabase() { await mongoose.disconnect(); globalThis.constructStockMongoose = undefined; }
