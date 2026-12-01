import path from "node:path";
import { unlink } from "node:fs/promises";
import mongoose from "mongoose";
import { assert, closeDatabase, collectionName, database, getManifest, objectId, resolveOwner, safeError, summarize, validateSnapshot } from "./shared";

const deletionOrder = [
  "audit_logs", "idempotency_keys", "alerts", "inventory_transactions", "inventory_balances", "inventory_batches",
  "consumptions", "wastages", "transfers", "goods_receipts", "purchase_orders", "site_assignments",
  "organization_memberships", "materials", "material_categories", "suppliers", "sites", "users",
] as const;

export async function resetDemo(owner: Awaited<ReturnType<typeof resolveOwner>>, options: { dryRun?: boolean } = {}) {
  const manifest = await getManifest(owner);
  assert(manifest?.state === "READY", "A completed demo manifest is required for safe reset.");
  assert(manifest.ownerUserId.toString() === owner.context.userId, "The demo manifest belongs to a different owner.");
  await validateSnapshot(owner, manifest);
  const db = await database(), organizationId = objectId(owner.context.organizationId);
  const userIds = manifest.owned.users.map(objectId);
  const counts = { ...summarize(manifest.owned), staff_sessions: await db.collection("sessions").countDocuments({ userId: { $in: userIds }, activeOrganizationId: organizationId }), staff_login_audits: await db.collection("audit_logs").countDocuments({ organizationId, actorUserId: { $in: userIds }, action: "auth.login", entityType: "session" }) };
  if (options.dryRun) return { organizationId: owner.context.organizationId, state: "DRY_RUN", wouldDelete: counts };
  await mongoose.connection.transaction(async (session) => {
    // The preflight is repeated immediately before deletion. The manifest lock
    // prevents another reset, while write conflicts abort concurrent edits.
    const claimed = await db.collection(collectionName).updateOne({ _id: manifest._id, organizationId, state: "READY" }, { $set: { state: "RESETTING", updatedAt: new Date() } }, { session });
    assert(claimed.matchedCount === 1, "Another demo reset is already running.");
    await db.collection("sessions").deleteMany({ userId: { $in: userIds }, activeOrganizationId: organizationId }, { session });
    await db.collection("audit_logs").deleteMany({ organizationId, actorUserId: { $in: userIds }, action: "auth.login", entityType: "session" }, { session });
    for (const name of deletionOrder) {
      const ids = (manifest.owned[name] ?? []).map(objectId);
      if (!ids.length) continue;
      const filter = name === "users" ? { _id: { $in: ids } } : { _id: { $in: ids }, organizationId };
      const result = await db.collection(name).deleteMany(filter, { session });
      // TTL removes idempotency keys independently; every other recorded record
      // must still exist or the transaction is aborted.
      if (name !== "idempotency_keys") assert(result.deletedCount === ids.length, `Reset found missing ${name}; no changes were committed.`);
    }
    const removed = await db.collection(collectionName).deleteOne({ _id: manifest._id, organizationId, state: "RESETTING" }, { session });
    assert(removed.deletedCount === 1, "Demo manifest could not be removed.");
  });
  try { await unlink(path.resolve(process.env.DEMO_CREDENTIAL_FILE || path.join(process.cwd(), ".local", "demo-credentials.json"))); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  return { organizationId: owner.context.organizationId, state: "RESET", deleted: counts };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  try {
    const dryRun = process.argv.slice(2).includes("--dry-run");
    assert(process.argv.slice(2).every((part) => part === "--dry-run"), "Only --dry-run is supported.");
    process.stdout.write(`${JSON.stringify(await resetDemo(await resolveOwner(), { dryRun }), null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`Demo reset failed: ${safeError(error)}\n`);
    process.exitCode = 1;
  } finally { await closeDatabase(); }
}
