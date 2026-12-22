/**
 * @module controllers/ingredientController
 *
 * Input validation and response formatting for the org-wide ingredient
 * catalog and per-location ingredient configuration.
 */

import type { Request, Response, NextFunction } from "express";
import { z } from "zod";
import pino from "pino";
import { getUserLocationContext, assertLocationAccess } from "../services/locationContextService.js";
import { forViewer } from "../utils/costFields.js";
import {
  createIngredient,
  listIngredients,
  getIngredient,
  updateIngredient,
  listLocationIngredients,
  updateLocationIngredient,
  addUnitConversion,
  listUnitConversions,
  deleteUnitConversion,
  createSupplier,
  listSuppliers,
  updateSupplier,
  deleteSupplier,
  getIngredientStockAcrossLocations,
  getSupplierLocations,
  setSupplierLocations,
  assignSupplierToIngredient,
  listIngredientSuppliers,
  updateIngredientSupplier,
  removeIngredientSupplier,
  listSupplierIngredientIds,
  bulkActivateItems,
  bulkDeactivateItems,
  copyActivationFromLocation,
  getActivationStatus,
  getIngredientTransactions,
  getIngredientUsage,
  softDeleteIngredient,
  getSupplierInOrg,
  IngredientError,
} from "../services/ingredientService.js";
import { invalidateConversionCache } from "../services/unitConversionService.js";
import { databaseFields } from "../db/databaseError.js";

const logger = pino({ name: "ingredientController" });

const VALID_CATEGORIES = [
  "proteins", "produce", "dairy", "dry_goods", "beverages",
  "spirits", "frozen", "bakery", "condiments", "other",
] as const;

const CreateIngredientSchema = z.object({
  ingredientName: z.string().min(1).max(200),
  ingredientCategory: z.enum(VALID_CATEGORIES),
  baseUnit: z.string().min(1).max(20),
  contentQty: z.string().refine(
    (v) => !isNaN(Number(v)) && Number(v) > 0, "Must be a positive number",
  ).nullable().optional(),
  contentUnit: z.string().max(20).nullable().optional(),
  densityGPerMl: z.string().refine(
    (v) => !isNaN(Number(v)) && Number(v) > 0, "Must be a positive number",
  ).nullable().optional(),
  purchaseUnit: z.string().max(20).nullable().optional(),
  packQty: z.string().refine(
    (v) => !isNaN(Number(v)) && Number(v) > 0, "Must be a positive number",
  ).optional(),
  description: z.string().max(2000).optional(),
  unitCost: z.string().refine(
    (v) => !isNaN(Number(v)) && Number(v) >= 0, "Must be a non-negative number",
  ).optional(),
  parLevel: z.string().refine(
    (v) => !isNaN(Number(v)) && Number(v) >= 0, "Must be a non-negative number",
  ).optional(),
  reorderQty: z.string().refine(
    (v) => !isNaN(Number(v)) && Number(v) >= 0, "Must be a non-negative number",
  ).optional(),
  itemType: z.enum(["KITCHEN_INGREDIENT", "FOH_CONSUMABLE", "OPERATIONAL_SUPPLY"]).optional(),
  fifoApplicable: z.string().optional(),
  containsDairyInd: z.boolean().optional(),
  containsGlutenInd: z.boolean().optional(),
  containsNutsInd: z.boolean().optional(),
  containsShellfishInd: z.boolean().optional(),
  containsEggsInd: z.boolean().optional(),
  isVegetarianInd: z.boolean().optional(),
});

const UpdateIngredientSchema = z.object({
  ingredientName: z.string().min(1).max(200).optional(),
  ingredientCategory: z.enum(VALID_CATEGORIES).optional(),
  baseUnit: z.string().min(1).max(20).optional(),
  contentQty: z.string().refine(
    (v) => !isNaN(Number(v)) && Number(v) > 0, "Must be a positive number",
  ).nullable().optional(),
  contentUnit: z.string().max(20).nullable().optional(),
  densityGPerMl: z.string().refine(
    (v) => !isNaN(Number(v)) && Number(v) > 0, "Must be a positive number",
  ).nullable().optional(),
  purchaseUnit: z.string().max(20).nullable().optional(),
  packQty: z.string().refine(
    (v) => !isNaN(Number(v)) && Number(v) > 0, "Must be a positive number",
  ).nullable().optional(),
  description: z.string().max(2000).nullable().optional(),
  unitCost: z.string().refine(
    (v) => !isNaN(Number(v)) && Number(v) >= 0, "Must be a non-negative number",
  ).nullable().optional(),
  parLevel: z.string().refine(
    (v) => !isNaN(Number(v)) && Number(v) >= 0, "Must be a non-negative number",
  ).nullable().optional(),
  reorderQty: z.string().refine(
    (v) => !isNaN(Number(v)) && Number(v) >= 0, "Must be a non-negative number",
  ).nullable().optional(),
  itemType: z.enum(["KITCHEN_INGREDIENT", "FOH_CONSUMABLE", "OPERATIONAL_SUPPLY"]).optional(),
  fifoApplicable: z.string().optional(),
  containsDairyInd: z.boolean().optional(),
  containsGlutenInd: z.boolean().optional(),
  containsNutsInd: z.boolean().optional(),
  containsShellfishInd: z.boolean().optional(),
  containsEggsInd: z.boolean().optional(),
  isVegetarianInd: z.boolean().optional(),
});

const AddConversionSchema = z.object({
  fromUnit: z.string().min(1).max(20),
  toBaseFactor: z.string().refine(
    (v) => !isNaN(Number(v)) && Number(v) > 0,
    "Must be a positive number",
  ),
});

const UpdateLocationIngredientSchema = z.object({
  parLevel: z.string().refine(
    (v) => !isNaN(Number(v)) && Number(v) >= 0,
    "Must be a non-negative number",
  ).optional(),
  reorderQty: z.string().refine(
    (v) => !isNaN(Number(v)) && Number(v) >= 0,
    "Must be a non-negative number",
  ).optional(),
  fohParLevel: z.string().refine(
    (v) => !isNaN(Number(v)) && Number(v) >= 0,
    "Must be a non-negative number",
  ).nullable().optional(),
  unitCost: z.string().refine(
    (v) => !isNaN(Number(v)) && Number(v) >= 0,
    "Must be a non-negative number",
  ).nullable().optional(),
  supplierId: z.string().uuid().nullable().optional(),
  unitOverride: z.string().max(20).nullable().optional(),
  categoryOverride: z.enum(VALID_CATEGORIES).nullable().optional(),
  activeInd: z.boolean().optional(),
});

const SUPPLIER_CATEGORIES = ["food", "packaging", "cleaning", "equipment", "multi"] as const;
const PAYMENT_TERMS = ["cod", "net_7", "net_14", "net_30", "net_60", "prepaid"] as const;
const ORDERING_METHODS = ["email", "phone", "portal", "edi", "in_person"] as const;

const CreateSupplierSchema = z.object({
  supplierName: z.string().min(1).max(200),
  supplierCategory: z.enum(SUPPLIER_CATEGORIES).optional(),
  paymentTerms: z.enum(PAYMENT_TERMS).optional(),
  orderingMethod: z.enum(ORDERING_METHODS).optional(),
  deliveryDays: z.string().max(100).optional(),
  currency: z.string().length(3).optional(),
  contactName: z.string().max(200).optional(),
  contactEmail: z.string().email().max(255).optional(),
  contactPhone: z.string().max(50).optional(),
  website: z.string().max(500).optional(),
  addressLine1: z.string().max(200).optional(),
  addressLine2: z.string().max(200).optional(),
  suburb: z.string().max(100).optional(),
  state: z.string().max(100).optional(),
  country: z.string().max(100).optional(),
  postcode: z.string().max(20).optional(),
  leadTimeDays: z.number().int().min(0).max(365).optional(),
  minimumOrderValue: z.string().refine(
    (v) => !isNaN(Number(v)) && Number(v) >= 0, "Must be a non-negative number",
  ).optional(),
  notes: z.string().max(2000).optional(),
  locationIds: z.array(z.string().uuid()).optional(),
});

const UpdateSupplierSchema = z.object({
  supplierName: z.string().min(1).max(200).optional(),
  supplierCategory: z.enum(SUPPLIER_CATEGORIES).nullable().optional(),
  paymentTerms: z.enum(PAYMENT_TERMS).nullable().optional(),
  orderingMethod: z.enum(ORDERING_METHODS).nullable().optional(),
  deliveryDays: z.string().max(100).nullable().optional(),
  currency: z.string().length(3).optional(),
  contactName: z.string().max(200).nullable().optional(),
  contactEmail: z.string().email().max(255).nullable().optional(),
  contactPhone: z.string().max(50).nullable().optional(),
  website: z.string().max(500).nullable().optional(),
  addressLine1: z.string().max(200).nullable().optional(),
  addressLine2: z.string().max(200).nullable().optional(),
  suburb: z.string().max(100).nullable().optional(),
  state: z.string().max(100).nullable().optional(),
  country: z.string().max(100).nullable().optional(),
  postcode: z.string().max(20).nullable().optional(),
  leadTimeDays: z.number().int().min(0).max(365).nullable().optional(),
  minimumOrderValue: z.string().refine(
    (v) => !isNaN(Number(v)) && Number(v) >= 0, "Must be a non-negative number",
  ).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  locationIds: z.array(z.string().uuid()).optional(),
});

/** Resolve the user's org ID from their location context. */
async function resolveOrgId(req: Request, res: Response): Promise<number | null> {
  const ctx = await getUserLocationContext(req.user!.sub);
  // Prefer a location's org; fall back to the admin's org membership so a
  // location-less org admin can still manage org-wide records (e.g. suppliers).
  const orgId = ctx.locations[0]?.organisationId ?? ctx.organisationId;
  if (orgId === null) {
    res.status(400).json({ error: "You are not a member of any organisation" });
    return null;
  }
  return orgId;
}

// ─── Org-wide ingredient CRUD ─────────────────────────────────────

export async function handleCreateIngredient(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const parsed = CreateIngredientSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      return;
    }

    const row = await createIngredient(orgId, parsed.data);
    logger.info({ ingredientId: row.ingredientId, userId: req.user!.sub }, "Ingredient created");
    res.status(201).json(row);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === "23505") {
      res.status(409).json({ error: "An ingredient with this name already exists" });
      return;
    }
    next(err);
  }
}

export async function handleListIngredients(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const category = req.query.category as string | undefined;
    const search = req.query.search as string | undefined;
    const itemType = req.query.itemType as string | undefined;

    const rows = await listIngredients(orgId, { category, search, itemType });
    res.json(rows.map((r) => forViewer(req.user!, r)));
  } catch (err) {
    next(err);
  }
}

export async function handleUpdateIngredient(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const parsed = UpdateIngredientSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      return;
    }

    const row = await updateIngredient(req.params.id as string, orgId, parsed.data);
    if (!row) { res.status(404).json({ error: "Ingredient not found" }); return; }

    logger.info({ ingredientId: row.ingredientId, userId: req.user!.sub }, "Ingredient updated");
    res.json(row);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === "23505") {
      res.status(409).json({ error: "An ingredient with this name already exists" });
      return;
    }
    next(err);
  }
}

// ─── Unit conversions ─────────────────────────────────────────────

export async function handleAddConversion(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const ing = await getIngredient(req.params.id as string, orgId);
    if (!ing) { res.status(404).json({ error: "Ingredient not found" }); return; }

    const parsed = AddConversionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      return;
    }

    const row = await addUnitConversion(req.params.id as string, parsed.data.fromUnit, parsed.data.toBaseFactor);
    invalidateConversionCache(req.params.id as string);
    logger.info({ ingredientId: req.params.id as string, fromUnit: parsed.data.fromUnit }, "Unit conversion added");
    res.status(201).json(row);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === "23505") {
      res.status(409).json({ error: "A conversion for this unit already exists" });
      return;
    }
    next(err);
  }
}

export async function handleListConversions(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const ing = await getIngredient(req.params.id as string, orgId);
    if (!ing) { res.status(404).json({ error: "Ingredient not found" }); return; }

    const rows = await listUnitConversions(req.params.id as string);
    res.json({ baseUnit: ing.baseUnit, conversions: rows });
  } catch (err) {
    next(err);
  }
}

export async function handleDeleteConversion(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const ing = await getIngredient(req.params.id as string, orgId);
    if (!ing) { res.status(404).json({ error: "Ingredient not found" }); return; }

    const row = await deleteUnitConversion(req.params.conversionId as string, req.params.id as string);
    if (!row) { res.status(404).json({ error: "Conversion not found" }); return; }

    invalidateConversionCache(row.ingredientId);
    logger.info({ conversionId: req.params.conversionId as string }, "Unit conversion deleted");
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
}

// ─── Location ingredient config ───────────────────────────────────

export async function handleListLocationIngredients(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const rows = await listLocationIngredients(req.params.locId as string, orgId);
    res.json(rows.map((r) => forViewer(req.user!, r)));
  } catch (err) {
    next(err);
  }
}

export async function handleUpdateLocationIngredient(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const parsed = UpdateLocationIngredientSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      return;
    }

    const row = await updateLocationIngredient(req.params.id as string, req.params.locId as string, orgId, parsed.data);
    if (!row) { res.status(404).json({ error: "Location ingredient config not found" }); return; }

    logger.info(
      { ingredientId: req.params.id as string, locationId: req.params.locId as string, userId: req.user!.sub },
      "Location ingredient config updated",
    );
    res.json(row);
  } catch (err) {
    next(err);
  }
}

// ─── Cross-location stock ────────────────────────────────────────

export async function handleGetIngredientStockLevels(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const ing = await getIngredient(req.params.id as string, orgId);
    if (!ing) { res.status(404).json({ error: "Ingredient not found" }); return; }

    const rows = await getIngredientStockAcrossLocations(req.params.id as string, orgId);
    res.json(rows.map((r) => forViewer(req.user!, r)));
  } catch (err) {
    next(err);
  }
}

// ─── Ingredient-Supplier assignments ─────────────────────────────

const AssignSupplierSchema = z.object({
  supplierId: z.string().uuid(),
  packCost: z.string().refine(
    (v) => !isNaN(Number(v)) && Number(v) >= 0, "Must be a non-negative number",
  ).optional(),
  costPerUnit: z.string().refine(
    (v) => !isNaN(Number(v)) && Number(v) >= 0, "Must be a non-negative number",
  ).optional(),
  supplierItemCode: z.string().max(100).optional(),
  leadTimeDays: z.number().int().min(0).max(365).optional(),
  minimumOrderQty: z.string().refine(
    (v) => !isNaN(Number(v)) && Number(v) >= 0, "Must be a non-negative number",
  ).optional(),
  preferredInd: z.boolean().optional(),
});

const UpdateIngredientSupplierSchema = z.object({
  costPerUnit: z.string().refine(
    (v) => !isNaN(Number(v)) && Number(v) >= 0, "Must be a non-negative number",
  ).nullable().optional(),
  supplierItemCode: z.string().max(100).nullable().optional(),
  leadTimeDays: z.number().int().min(0).max(365).nullable().optional(),
  minimumOrderQty: z.string().refine(
    (v) => !isNaN(Number(v)) && Number(v) >= 0, "Must be a non-negative number",
  ).nullable().optional(),
  preferredInd: z.boolean().optional(),
});

export async function handleAssignSupplier(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const ing = await getIngredient(req.params.id as string, orgId);
    if (!ing) { res.status(404).json({ error: "Ingredient not found" }); return; }

    const parsed = AssignSupplierSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      return;
    }

    const { supplierId, ...data } = parsed.data;
    const sup = await getSupplierInOrg(supplierId, orgId);
    if (!sup) { res.status(404).json({ error: "Supplier not found" }); return; }

    const row = await assignSupplierToIngredient(req.params.id as string, supplierId, data);
    logger.info({ ingredientId: req.params.id, supplierId, userId: req.user!.sub }, "Supplier assigned to ingredient");
    res.status(201).json(row);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === "23505") {
      res.status(409).json({ error: "This supplier is already assigned to this item" });
      return;
    }
    next(err);
  }
}

export async function handleListIngredientSuppliers(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const ing = await getIngredient(req.params.id as string, orgId);
    if (!ing) { res.status(404).json({ error: "Ingredient not found" }); return; }

    const rows = await listIngredientSuppliers(req.params.id as string);
    res.json(rows.map((r) => forViewer(req.user!, r)));
  } catch (err) {
    next(err);
  }
}

export async function handleUpdateIngredientSupplier(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const ing = await getIngredient(req.params.id as string, orgId);
    if (!ing) { res.status(404).json({ error: "Ingredient not found" }); return; }

    const sup = await getSupplierInOrg(req.params.supId as string, orgId);
    if (!sup) { res.status(404).json({ error: "Supplier not found" }); return; }

    const parsed = UpdateIngredientSupplierSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      return;
    }

    const row = await updateIngredientSupplier(req.params.id as string, req.params.supId as string, parsed.data);
    if (!row) { res.status(404).json({ error: "Supplier assignment not found" }); return; }

    logger.info({ ingredientId: req.params.id, supplierId: req.params.supId, userId: req.user!.sub }, "Ingredient supplier updated");
    res.json(row);
  } catch (err) {
    next(err);
  }
}

export async function handleRemoveIngredientSupplier(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const ing = await getIngredient(req.params.id as string, orgId);
    if (!ing) { res.status(404).json({ error: "Ingredient not found" }); return; }

    const sup = await getSupplierInOrg(req.params.supId as string, orgId);
    if (!sup) { res.status(404).json({ error: "Supplier not found" }); return; }

    const row = await removeIngredientSupplier(req.params.id as string, req.params.supId as string);
    if (!row) { res.status(404).json({ error: "Supplier assignment not found" }); return; }

    logger.info({ ingredientId: req.params.id, supplierId: req.params.supId, userId: req.user!.sub }, "Supplier removed from ingredient");
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
}

// ─── Supplier CRUD ───────────────────────────────────────────────

export async function handleCreateSupplier(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const parsed = CreateSupplierSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      return;
    }

    const { locationIds, ...supplierData } = parsed.data;
    const row = await createSupplier(orgId, supplierData);
    if (locationIds && locationIds.length > 0) {
      await setSupplierLocations(row.supplierId, locationIds, orgId);
    }
    logger.info({ supplierId: row.supplierId, userId: req.user!.sub }, "Supplier created");
    res.status(201).json(row);
  } catch (err: unknown) {
    if (err instanceof IngredientError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    // The location links are written here too: only the name index means a duplicate name.
    const { code, constraint_name } = databaseFields(err);
    if (code === "23505" && constraint_name === "idx_supplier_org_name") {
      res.status(409).json({ error: "A supplier with this name already exists" });
      return;
    }
    next(err);
  }
}

export async function handleListSuppliers(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const rows = await listSuppliers(orgId);
    res.json(rows);
  } catch (err) {
    next(err);
  }
}

export async function handleUpdateSupplier(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const parsed = UpdateSupplierSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      return;
    }

    const { locationIds, ...supplierData } = parsed.data;
    const row = await updateSupplier(req.params.id as string, orgId, supplierData);
    if (!row) { res.status(404).json({ error: "Supplier not found" }); return; }
    if (locationIds !== undefined) {
      await setSupplierLocations(row.supplierId, locationIds, orgId);
    }
    logger.info({ supplierId: row.supplierId, userId: req.user!.sub }, "Supplier updated");
    res.json(row);
  } catch (err: unknown) {
    if (err instanceof IngredientError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    // The location links are written here too: only the name index means a duplicate name.
    const { code, constraint_name } = databaseFields(err);
    if (code === "23505" && constraint_name === "idx_supplier_org_name") {
      res.status(409).json({ error: "A supplier with this name already exists" });
      return;
    }
    next(err);
  }
}

export async function handleDeleteSupplier(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const row = await deleteSupplier(req.params.id as string, orgId);
    if (!row) { res.status(404).json({ error: "Supplier not found" }); return; }

    logger.info({ supplierId: row.supplierId, userId: req.user!.sub }, "Supplier soft-deleted");
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
}

export async function handleGetSupplierLocations(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const sup = await getSupplierInOrg(req.params.id as string, orgId);
    if (!sup) { res.status(404).json({ error: "Supplier not found" }); return; }

    const rows = await getSupplierLocations(req.params.id as string);
    res.json(rows);
  } catch (err) {
    next(err);
  }
}

// ─── Location activation (bulk) ─────────────────────────────────

/** POST /locations/:locId/activate-items */
export async function handleBulkActivate(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const { ingredientIds } = req.body;
    if (!Array.isArray(ingredientIds) || !ingredientIds.length) {
      res.status(400).json({ error: "ingredientIds array is required" });
      return;
    }

    const result = await bulkActivateItems(req.params.locId as string, ingredientIds, orgId);
    res.json(result);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("not found in organisation")) {
      res.status(400).json({ error: msg });
      return;
    }
    next(err);
  }
}

/** POST /locations/:locId/deactivate-items */
export async function handleBulkDeactivate(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const { ingredientIds } = req.body;
    if (!Array.isArray(ingredientIds) || !ingredientIds.length) {
      res.status(400).json({ error: "ingredientIds array is required" });
      return;
    }

    const result = await bulkDeactivateItems(req.params.locId as string, ingredientIds, orgId);
    res.json(result);
  } catch (err) {
    next(err);
  }
}

/** POST /locations/:locId/copy-activation */
export async function handleCopyActivation(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const { sourceLocationId } = req.body;
    if (!sourceLocationId) {
      res.status(400).json({ error: "sourceLocationId is required" });
      return;
    }
    // Copying reads the source's item list: it must be a location the caller may use, as the target is (route guard).
    await assertLocationAccess(req.user!, String(sourceLocationId));

    const result = await copyActivationFromLocation(sourceLocationId, req.params.locId as string, orgId);
    res.json(result);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("no activated items")) {
      res.status(400).json({ error: msg });
      return;
    }
    next(err);
  }
}

/** GET /locations/:locId/activation-status */
export async function handleGetActivationStatus(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const result = await getActivationStatus(req.params.locId as string, orgId);
    res.json(result);
  } catch (err) {
    next(err);
  }
}

/** GET /ingredients/:id/transactions */
export async function handleGetIngredientTransactions(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const ingredientId = req.params.id as string;
    const ing = await getIngredient(ingredientId, orgId);
    if (!ing) { res.status(404).json({ error: "Ingredient not found" }); return; }

    const month = (req.query.month as string) || new Date().toISOString().slice(0, 7);

    const result = await getIngredientTransactions(ingredientId, orgId, month);
    res.json(result);
  } catch (err) {
    next(err);
  }
}

export async function handleGetSupplierIngredientIds(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const sup = await getSupplierInOrg(req.params.supplierId as string, orgId);
    if (!sup) { res.status(404).json({ error: "Supplier not found" }); return; }

    const ids = await listSupplierIngredientIds(req.params.supplierId as string);
    res.json(ids);
  } catch (err) {
    next(err);
  }
}

export async function handleGetIngredientUsage(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const ing = await getIngredient(req.params.id as string, orgId);
    if (!ing) { res.status(404).json({ error: "Ingredient not found" }); return; }

    const usage = await getIngredientUsage(req.params.id as string);
    res.json(usage);
  } catch (err) {
    next(err);
  }
}

export async function handleSoftDeleteIngredient(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    const orgId = await resolveOrgId(req, res);
    if (orgId === null) return;

    const ing = await getIngredient(req.params.id as string, orgId);
    if (!ing) { res.status(404).json({ error: "Ingredient not found" }); return; }

    const usage = await getIngredientUsage(req.params.id as string);
    if (usage.length > 0) {
      const names = usage.map((u) => u.menuItemName).join(", ");
      res.status(409).json({
        error: `Cannot delete: used by ${usage.length} menu item${usage.length > 1 ? "s" : ""} (${names})`,
        menuItems: usage,
      });
      return;
    }

    const deleted = await softDeleteIngredient(req.params.id as string, orgId, req.user!.sub);
    logger.info({ ingredientId: req.params.id, userId: req.user!.sub }, "Ingredient soft-deleted");
    res.json(deleted);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("not found") || msg.includes("already soft-deleted")) {
      res.status(404).json({ error: msg });
      return;
    }
    next(err);
  }
}
