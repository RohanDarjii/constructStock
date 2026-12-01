import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { Organization, User } from "@/modules/auth/models/identity";
import { login, registerCompany } from "@/modules/auth/services/auth-service";
import { loginSchema } from "@/modules/auth/schemas/auth";
import { verifyPassword } from "@/modules/auth/services/security";
import { getDashboard } from "@/modules/dashboard/services/dashboard-service";
import { getReport } from "@/modules/reports/services/report-service";
import { Site } from "@/modules/sites/models/site";
import { createSiteSchema } from "@/modules/sites/schemas/site";
import { createSite } from "@/modules/sites/services/site-service";
import { seedDemo } from "../../scripts/demo/seed";
import { resetDemo } from "../../scripts/demo/reset";
import { validateDemo } from "../../scripts/demo/validate";
import { staffIdentity } from "../../scripts/demo/shared";

let replicaSet: MongoMemoryReplSet;
let tempDirectory: string;

beforeAll(async () => {
  replicaSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  tempDirectory = await mkdtemp(path.join(tmpdir(), "constructstock-demo-test-"));
  process.env.MONGODB_URI = replicaSet.getUri();
  process.env.MONGODB_DB_NAME = "constructstock_demo_seed_test";
  process.env.APP_URL = "http://localhost:3000";
  process.env.TOKEN_PEPPER = "test-only-pepper-with-more-than-thirty-two-characters";
  process.env.DEMO_ADMIN_EMAIL = "admin@gmail.com";
  process.env.DEMO_CREDENTIAL_FILE = path.join(tempDirectory, "credentials.json");
});

afterAll(async () => {
  await mongoose.disconnect();
  globalThis.constructStockMongoose = undefined;
  await replicaSet?.stop();
  if (tempDirectory) await rm(tempDirectory, { recursive: true, force: true });
  delete process.env.DEMO_CREDENTIAL_FILE;
});

describe("demo data lifecycle", () => {
  it("seeds interconnected workflows, validates balances, reruns safely, and resets only demo records", async () => {
    const registered = await registerCompany({ companyName: "Existing Demo GmbH", ownerName: "Existing Owner", email: "admin@gmail.com", password: "test-only-owner-password-123", currencyCode: "EUR" }, null);
    const owner = (await login({ email: "admin@gmail.com", password: "test-only-owner-password-123" }, null, null)).identity;
    const ownerHash = (await User.findOne({ email: "admin@gmail.com" }).select("+passwordHash"))!.passwordHash;
    const otherCompany = await registerCompany({ companyName: "Other Customer GmbH", ownerName: "Other Owner", email: "other-customer@example.com", password: "test-only-other-password-123", currencyCode: "EUR" }, null);
    const otherOwner = (await login({ email: "other-customer@example.com", password: "test-only-other-password-123" }, null, null)).identity;
    const otherSite = await createSite(otherOwner, createSiteSchema.parse({ code: "CUSTOMER-01", name: "Customer Site", location: { city: "Berlin", country: "Deutschland" }, status: "ACTIVE" }));
    const preview = await seedDemo(owner, { dryRun: true });
    expect(preview.state).toBe("NOT_SEEDED");
    const seeded = await seedDemo(owner);
    expect(seeded.state).toBe("READY");
    expect(seeded.counts).toMatchObject({ users: 5, sites: 6, suppliers: 8, materials: 25, purchase_orders: 15, goods_receipts: 12, inventory_batches: 30, consumptions: 50, wastages: 20, transfers: 10 });
    const validation = await validateDemo(owner);
    expect(validation.dashboard.inventoryValue).not.toBe("0.00");
    expect(validation.dashboard.outOfStock).toBeGreaterThan(0);
    expect(validation.reports.consumptionRows).toBe(50);
    const passwords = JSON.parse(await readFile(process.env.DEMO_CREDENTIAL_FILE!, "utf8")) as Record<string, string>;
    const storekeeper = await User.findOne({ email: "demo.store1@constructstock.example" }).select("+passwordHash");
    expect(await verifyPassword(storekeeper!.passwordHash, passwords[storekeeper!.email])).toBe(true);
    const staffLogin = await login(loginSchema.parse({ email: storekeeper!.email, password: passwords[storekeeper!.email] }), null, null);
    expect(staffLogin.identity.membership.role).toBe("STOREKEEPER");
    expect(staffLogin.identity.context.assignedSiteIds).toHaveLength(3);
    const manager = await staffIdentity(owner, "demo.north@constructstock.example");
    expect((await getDashboard(manager, {})).sites).toHaveLength(3);
    await expect(getReport(await staffIdentity(owner, storekeeper!.email), "inventory", {})).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await seedDemo(owner)).counts).toEqual(seeded.counts);
    const site = await Site.findOne({ organizationId: registered.organization.id, code: "CSD-01" });
    expect(site).toBeTruthy();
    await Site.collection.updateOne({ _id: site!._id }, { $set: { name: "Changed after seeding" } });
    await expect(resetDemo(owner)).rejects.toThrow(/changed|edited|unsafe/);
    await Site.collection.updateOne({ _id: site!._id }, { $set: { name: "Hafenbogen · Rohbau" } });
    expect((await resetDemo(owner, { dryRun: true })).state).toBe("DRY_RUN");
    expect((await resetDemo(owner)).state).toBe("RESET");
    expect(await Site.countDocuments({ organizationId: registered.organization.id, code: /^CSD-/ })).toBe(0);
    expect(await Organization.exists({ _id: registered.organization.id })).toBeTruthy();
    expect(await User.exists({ email: "admin@gmail.com" })).toBeTruthy();
    expect((await User.findOne({ email: "admin@gmail.com" }).select("+passwordHash"))!.passwordHash).toBe(ownerHash);
    expect(await Organization.exists({ _id: otherCompany.organization.id })).toBeTruthy();
    expect(await Site.exists({ _id: otherSite.id, organizationId: otherCompany.organization.id })).toBeTruthy();
  }, 300_000);
});
