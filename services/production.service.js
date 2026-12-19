const crypto = require("crypto");
const mongoose = require("mongoose");
const { Product } = require("../models/product");
const { Cake } = require("../models/cake");
const { Recipe } = require("../models/recipe");
const { RecipeVersion } = require("../models/recipeVersion");
const { Ingredient } = require("../models/ingredient");
const { ProductRecipe } = require("../models/productRecipe");
const { RecipeOutput } = require("../models/recipeOutput");
const { RecipeVariant } = require("../models/recipeVariant");
const { Production } = require("../models/production");
const { StockBalance } = require("../models/stockBalance");
const { StockMovement } = require("../models/stockMovement");

const EPSILON = 1e-8;
const round = (n) => Number(Number(n).toFixed(6));
const error = (message, statusCode = 400, code) => Object.assign(new Error(message), { statusCode, code });
const UNITS = { kg: ["g", 1000], g: ["g", 1], l: ["ml", 1000], ml: ["ml", 1], unidad: ["unidad", 1], porción: ["porción", 1], docena: ["unidad", 12] };

function convert(value, from, to) {
  const a = UNITS[from], b = UNITS[to];
  if (!a || !b || a[0] !== b[0]) throw error(`Unidades incompatibles: ${from} → ${to}`, 400, "UNIT_MISMATCH");
  return round(Number(value) * a[1] / b[1]);
}

function normalizeRows(rows) {
  if (!Array.isArray(rows) || !rows.length) throw error("La producción debe incluir productos");
  const grouped = new Map();
  for (const row of rows) {
    if (!row || !mongoose.isValidObjectId(row.productId)) throw error("Producto inválido");
    const quantity = Number(row.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10000) throw error("La cantidad debe ser un entero positivo");
    const id = String(row.productId);
    grouped.set(id, (grouped.get(id) || 0) + quantity);
  }
  return [...grouped]
    .map(([productId, quantity]) => {
      if (quantity > 10000) throw error("La cantidad total por producto no puede superar 10000");
      return { productId, quantity };
    })
    .sort((a, b) => a.productId.localeCompare(b.productId));
}

function legacyRecipeBase(cake) {
  if (!cake) return null;
  const quantity = Number(cake.yieldQuantity);
  if (!Number.isFinite(quantity) || quantity <= 0) return null;
  const unit = cake.yieldUnit || "unidad";
  const conversions = {
    kg: { unit: "g", factor: 1000 }, g: { unit: "g", factor: 1 },
    l: { unit: "ml", factor: 1000 }, ml: { unit: "ml", factor: 1 },
    unidad: { unit: "unidad", factor: 1 }, porción: { unit: "unidad", factor: 1 },
    docena: { unit: "unidad", factor: 12 },
  };
  const conversion = conversions[unit];
  return conversion ? { baseQuantity: round(quantity * conversion.factor), baseUnit: conversion.unit } : null;
}

async function buildPlan(rows, session = null, productionMode = "PRODUCT") {
  const withSession = (query) => session ? query.session(session) : query;
  const products = normalizeRows(rows);
  const productIds = products.map(x => x.productId);

  // Una consulta por colección en lugar de consultas secuenciales por cada línea.
  const [productDocs, mappingDocs, candidateOutputs] = await Promise.all([
    withSession(Product.find({ _id: { $in: productIds }, isActive: true }).select("name inventoryUnit")).lean(),
    withSession(ProductRecipe.find({ product: { $in: productIds }, isActive: true }).select("product recipe recipeConsumption recipeUnit additionalIngredients")).lean(),
    withSession(RecipeOutput.find({ product: { $in: productIds } }).select("recipeVersion recipeVariant product quantity unit").lean()),
  ]);
  const productById = new Map(productDocs.map(item => [String(item._id), item]));
  const mappingByProduct = new Map(mappingDocs.map(item => [String(item.product), item]));
  for (const row of products) {
    if (!productById.has(row.productId)) throw error("Producto inexistente o inactivo", 404, "PRODUCT_NOT_FOUND");
  }

  const candidateVersionIds = [...new Set(candidateOutputs.filter(item => item.recipeVersion).map(item => String(item.recipeVersion)))];
  const candidateVersions = candidateVersionIds.length
    ? await withSession(RecipeVersion.find({ _id: { $in: candidateVersionIds } }).select("recipe versionNumber").lean())
    : [];
  const recipeIds = [...new Set([
    ...mappingDocs.map(item => String(item.recipe)),
    ...candidateVersions.map(item => String(item.recipe)),
  ])];
  const recipeDocs = await withSession(Recipe.find({ _id: { $in: recipeIds }, isActive: true }).select("name currentVersion baseQuantity baseUnit legacyCakeId")).lean();
  const recipeById = new Map(recipeDocs.map(item => [String(item._id), item]));
  const legacyCakeIds = recipeDocs.filter(item => item.legacyCakeId).map(item => item.legacyCakeId);
  const legacyCakes = legacyCakeIds.length
    ? await withSession(Cake.find({ _id: { $in: legacyCakeIds } }).select("yieldQuantity yieldUnit").lean())
    : [];
  const cakeById = new Map(legacyCakes.map(item => [String(item._id), item]));

  const versionFilters = recipeDocs.map(recipe => ({ recipe: recipe._id, versionNumber: recipe.currentVersion }));
  const versions = versionFilters.length
    ? await withSession(RecipeVersion.find({ $or: versionFilters }))
      .populate("ingredients.ingredient", "name unit isActive")
      .lean()
    : [];
  const versionByRecipe = new Map(versions.map(item => [String(item.recipe), item]));
  const versionIds = versions.map(item => item._id);
  const [outputDocs, variantDocs] = versionIds.length ? await Promise.all([
    withSession(RecipeOutput.find({ recipeVersion: { $in: versionIds } }).select("recipeVersion recipeVariant product quantity unit").lean()),
    withSession(RecipeVariant.find({ recipeVersion: { $in: versionIds }, isActive: true }).select("recipeVersion isDefault").lean()),
  ]) : [[], []];
  const defaultVariantByVersion = new Map(variantDocs.filter(item => item.isDefault).map(item => [String(item.recipeVersion), String(item._id)]));
  const versionById = new Map(versions.map(item => [String(item._id), item]));
  const outputByRecipeAndProduct = new Map();
  const recipesByProduct = new Map();
  for (const output of outputDocs) {
    const version = versionById.get(String(output.recipeVersion));
    if (!version) continue;
    const defaultVariantId = defaultVariantByVersion.get(String(output.recipeVersion));
    if (output.recipeVariant && (!defaultVariantId || String(output.recipeVariant) !== defaultVariantId)) continue;
    const recipeId = String(version.recipe);
    const productId = String(output.product);
    const outputKey = `${recipeId}:${productId}`;
    if (!outputByRecipeAndProduct.has(outputKey)) outputByRecipeAndProduct.set(outputKey, output);
    if (!recipesByProduct.has(productId)) recipesByProduct.set(productId, new Set());
    recipesByProduct.get(productId).add(recipeId);
  }
  const additionalIds = [...new Set(mappingDocs.flatMap(item => (item.additionalIngredients || []).map(extra => String(extra.ingredient))))];
  const additionalDocs = additionalIds.length
    ? await withSession(Ingredient.find({ _id: { $in: additionalIds }, isActive: true }).lean())
    : [];
  const additionalById = new Map(additionalDocs.map(item => [String(item._id), item]));

  const productSnapshots = [];
  const required = new Map();
  const recipeBatchMultipliers = new Map();
  for (const row of products) {
    const product = productById.get(row.productId);
    const mapping = mappingByProduct.get(row.productId);
    let recipe = mapping ? recipeById.get(String(mapping.recipe)) : null;
    let output = null;
    if (mapping && recipe) {
      output = outputByRecipeAndProduct.get(`${String(recipe._id)}:${String(product._id)}`) || null;
    } else {
      const candidateRecipeIds = [...(recipesByProduct.get(String(product._id)) || [])];
      if (candidateRecipeIds.length !== 1) throw error(`El producto "${product.name}" no tiene una salida de receta inequívoca. Asociá una receta antes de producir.`, 409, "PRODUCT_RECIPE_MISSING");
      recipe = recipeById.get(candidateRecipeIds[0]);
      output = outputByRecipeAndProduct.get(`${candidateRecipeIds[0]}:${String(product._id)}`) || null;
    }
    if (!recipe) throw error(`La preparación base de "${product.name}" no existe o está inactiva`, 409);
    const version = versionByRecipe.get(String(recipe._id));
    if (!version) throw error(`La receta "${recipe.name}" no tiene versión vigente`, 409);
    const legacyBase = legacyRecipeBase(cakeById.get(String(recipe.legacyCakeId)));
    let baseQuantity = Number(recipe.baseQuantity) > 0 ? Number(recipe.baseQuantity) : legacyBase?.baseQuantity;
    let baseUnit = recipe.baseUnit || legacyBase?.baseUnit;
    let recipeConsumption = mapping?.recipeConsumption;
    let recipeUnit = mapping?.recipeUnit;
    let multiplier;

    if (output) {
      // RecipeOutput ya expresa cuánto producto terminado genera una receta.
      // Se usa esa relación directamente: no hace falta volver a asignar una
      // unidad/consumo manual para productos que tienen una salida configurada.
      const outputQuantityInProductUnit = convert(Number(output.quantity), output.unit, product.inventoryUnit || "unidad");
      if (outputQuantityInProductUnit <= 0) throw error(`Rendimiento inválido para "${product.name}"`, 409, "RECIPE_OUTPUT_INVALID");
      multiplier = row.quantity / outputQuantityInProductUnit;
      baseQuantity = Number.isFinite(baseQuantity) && baseQuantity > 0 ? baseQuantity : 1;
      baseUnit = ["g", "ml", "unidad"].includes(baseUnit) ? baseUnit : "unidad";
      recipeConsumption = (baseQuantity * multiplier) / row.quantity;
      recipeUnit = baseUnit;
    } else {
      if (!Number.isFinite(baseQuantity) || baseQuantity <= 0 || !["g", "ml", "unidad"].includes(baseUnit)) {
        throw error(`La receta "${recipe.name}" no tiene rendimiento configurado. Revisá el rendimiento de la receta original antes de producir.`, 409, "RECIPE_BASE_NOT_CONFIGURED");
      }
      if (!Number.isFinite(Number(recipeConsumption)) || Number(recipeConsumption) <= 0) throw error(`No se pudo determinar el consumo de receta para "${product.name}"`, 409, "PRODUCT_RECIPE_MISSING");
      if (recipeUnit !== baseUnit) throw error(`La unidad de consumo configurada para "${product.name}" no coincide con el rendimiento de "${recipe.name}" (${baseUnit}).`, 409, "RECIPE_UNIT_MISMATCH");
      multiplier = (Number(recipeConsumption) * row.quantity) / baseQuantity;
    }

    productSnapshots.push({
      product: product._id, productNameSnapshot: product.name, quantity: row.quantity,
      recipe: recipe._id, recipeNameSnapshot: recipe.name, recipeVersion: version.versionNumber,
      recipeBaseQuantity: baseQuantity, recipeBaseUnit: baseUnit,
      recipeConsumptionPerProduct: recipeConsumption,
    });
    if (productionMode === "RECIPE_BATCH") {
      const recipeKey = String(recipe._id);
      recipeBatchMultipliers.set(recipeKey, Math.max(recipeBatchMultipliers.get(recipeKey) || 0, multiplier));
    } else {
      for (const line of version.ingredients || []) {
        const ingredient = line.ingredient;
        if (!ingredient || ingredient.isActive === false) throw error("La receta contiene un ingrediente inexistente o inactivo", 409);
        const sourceUnit = line.quantityUnit || ingredient.unit;
        const quantity = convert(Number(line.quantity) * multiplier, sourceUnit, ingredient.unit);
        addRequired(required, ingredient, quantity, "RECIPE");
      }
    }
    {
      for (const extra of mapping?.additionalIngredients || []) {
        const ingredient = additionalById.get(String(extra.ingredient));
        if (!ingredient) throw error("Ingrediente adicional inexistente o inactivo", 409);
        addRequired(required, ingredient, convert(Number(extra.quantity) * row.quantity, extra.unit, ingredient.unit), "ADDITIONAL");
      }
    }
  }
  for (const [recipeId, multiplier] of recipeBatchMultipliers) {
    const version = versionByRecipe.get(recipeId);
    for (const line of version?.ingredients || []) {
      const ingredient = line.ingredient;
      if (!ingredient || ingredient.isActive === false) throw error("La receta contiene un ingrediente inexistente o inactivo", 409);
      const sourceUnit = line.quantityUnit || ingredient.unit;
      addRequired(required, ingredient, convert(Number(line.quantity) * multiplier, sourceUnit, ingredient.unit), "RECIPE");
    }
  }
  return { products: productSnapshots, ingredients: [...required.values()] };
}
function addRequired(map, ingredient, quantity, source) {
  const id = String(ingredient._id);
  const existing = map.get(id) || { ingredientId: id, name: ingredient.name, unit: ingredient.unit, quantity: 0, source };
  existing.quantity = round(existing.quantity + quantity);
  map.set(id, existing);
}

async function readBalances(lines) {
  if (!lines.length) return [];
  const ids = lines.map(line => line.ingredientId);
  const balances = await StockBalance.find({ itemType: "INGREDIENT", ingredient: { $in: ids } }).lean();
  const byIngredient = new Map(balances.map(item => [String(item.ingredient), item]));
  return lines.map(line => {
    const balance = byIngredient.get(String(line.ingredientId));
    const available = balance ? Number(balance.quantity) : 0;
    const missing = round(Math.max(0, line.quantity - available));
    return { ...line, available, missing };
  });
}
async function previewProduction(input) {
  const productionMode = input.productionMode === "RECIPE_BATCH" ? "RECIPE_BATCH" : "PRODUCT";
  const plan = await buildPlan(input.products, null, productionMode);
  const ingredients = await readBalances(plan.ingredients);
  return { ...plan, ingredients, shortages: ingredients.filter(x => x.missing > EPSILON).map(({ ingredientId, name, quantity, available, missing, unit }) => ({ ingredientId, name, required: quantity, available, missing, unit })) };
}

function validateOverrides(overrides) {
  if (overrides === undefined) return new Map();
  if (!Array.isArray(overrides)) throw error("overrides debe ser una lista");
  const map = new Map();
  for (const item of overrides) {
    if (!item || !mongoose.isValidObjectId(item.ingredientId) || map.has(String(item.ingredientId))) throw error("Ingrediente de excepción inválido o duplicado");
    map.set(String(item.ingredientId), item);
  }
  return map;
}

const canonicalize = (value) => {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    if (typeof value.toHexString === "function") return value.toHexString();
    return Object.fromEntries(
      Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]),
    );
  }
  return value;
};

const hashPayload = (payload) =>
  crypto.createHash("sha256").update(JSON.stringify(canonicalize(payload))).digest("hex");

function buildProductionPayload(input, actorId, operationId, overrides) {
  const producedAt = input.producedAt === undefined ? null : new Date(input.producedAt);
  if (producedAt && !Number.isFinite(producedAt.getTime())) {
    throw error("Fecha de producción inválida", 400, "INVALID_PRODUCED_AT");
  }
  if (input.notes !== undefined && typeof input.notes !== "string") {
    throw error("notes debe ser texto");
  }
  const notes = String(input.notes || "").trim();
  if (notes.length > 1000) throw error("Las notas no pueden superar 1000 caracteres");

  const normalizedOverrides = [...overrides.values()].map((item) => ({
    ingredientId: String(item.ingredientId),
    action: String(item.action || ""),
    note: String(item.note || "").trim(),
    actualQuantity: item.actualQuantity === undefined ? null : Number(item.actualQuantity),
    replacementIngredientId: item.replacementIngredientId ? String(item.replacementIngredientId) : null,
    replacementQuantity: item.replacementQuantity === undefined ? null : Number(item.replacementQuantity),
  })).sort((a, b) => a.ingredientId.localeCompare(b.ingredientId));

  return {
    operationId,
    actorId: String(actorId),
    products: normalizeRows(input.products),
    productionMode: input.productionMode === "RECIPE_BATCH" ? "RECIPE_BATCH" : "PRODUCT",
    overrides: normalizedOverrides,
    allowNegativeStock: input.allowNegativeStock === true,
    notes,
    producedAt: producedAt ? producedAt.toISOString() : null,
  };
}

async function getOrCreateBalance({ itemType, itemId, unit, session }) {
  const filter = itemType === "INGREDIENT"
    ? { itemType, ingredient: itemId }
    : { itemType, product: itemId };

  let balance = await StockBalance.findOne(filter).session(session);
  if (!balance) {
    const document = {
      itemType,
      ingredient: itemType === "INGREDIENT" ? itemId : null,
      product: itemType === "PRODUCT" ? itemId : null,
      quantity: 0,
      unit,
      version: 0,
      processingOperationId: null,
      processingAttemptId: null,
      processingExpiresAt: null,
    };
    const [created] = await StockBalance.create([document], { session });
    balance = created;
  }

  if (balance.unit !== unit) {
    throw error(`La unidad del saldo no coincide para ${itemType.toLowerCase()} ${itemId}`, 409, "STOCK_UNIT_MISMATCH");
  }
  if (balance.processingOperationId) {
    throw error("El artículo está bloqueado por otra operación de inventario", 409, "STOCK_ITEM_BUSY");
  }
  return balance;
}

async function applyProductionMovement({
  operationId, operationHash, lineKey, itemType, itemId, delta, unit,
  movementType, referenceId, actorId, allowNegativeStock, session,
}) {
  const balance = await getOrCreateBalance({ itemType, itemId, unit, session });
  const before = round(Number(balance.quantity));
  const after = round(before + delta);
  const previousVersion = Number(balance.version);

  if (after < -EPSILON && !allowNegativeStock) {
    throw error(`Stock insuficiente para ${itemType.toLowerCase()} ${itemId}`, 409, "INSUFFICIENT_STOCK");
  }

  const updated = await StockBalance.findOneAndUpdate(
    {
      _id: balance._id,
      version: previousVersion,
      quantity: balance.quantity,
      processingOperationId: null,
    },
    { $set: { quantity: after }, $inc: { version: 1 } },
    { new: true, session, runValidators: true },
  );
  if (!updated) {
    throw error("El saldo cambió durante la producción; reintentá la operación", 409, "STOCK_RACE");
  }

  const movement = makeMovement({
    operationId, operationHash, lineKey, itemType, itemId, delta,
    before, after, version: previousVersion, unit, movementType,
    referenceId, actorId,
  });
  const [createdMovement] = await StockMovement.create([movement], { session });

  const applied = await StockMovement.updateOne(
    { _id: createdMovement._id, status: "PENDING" },
    { $set: { status: "BALANCE_APPLIED" } },
    { session },
  );
  if (applied.modifiedCount !== 1) {
    throw error("No se pudo avanzar el movimiento de producción", 409, "MOVEMENT_STATE_CONFLICT");
  }
  const confirmed = await StockMovement.updateOne(
    { _id: createdMovement._id, status: "BALANCE_APPLIED" },
    { $set: { status: "CONFIRMED" } },
    { session },
  );
  if (confirmed.modifiedCount !== 1) {
    throw error("No se pudo confirmar el movimiento de producción", 409, "MOVEMENT_STATE_CONFLICT");
  }
}

async function createProduction(input, actorId) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw error("El cuerpo de producción es inválido");
  }
  if (typeof input.operationId !== "string") {
    throw error("operationId debe ser texto");
  }
  const operationId = input.operationId.trim();
  if (!operationId || operationId.length > 120) throw error("operationId es obligatorio (máximo 120 caracteres)");
  if (!mongoose.isValidObjectId(actorId)) throw error("Usuario inválido", 401);
  if (typeof input.allowNegativeStock !== "undefined" && typeof input.allowNegativeStock !== "boolean") {
    throw error("allowNegativeStock debe ser booleano");
  }

  const overrides = validateOverrides(input.overrides);
  const payload = buildProductionPayload(input, actorId, operationId, overrides);
  const payloadHash = hashPayload(payload);
  const allowNegativeStock = payload.allowNegativeStock;
  const session = await mongoose.startSession();
  let result;

  try {
    await session.withTransaction(async () => {
      const previous = await Production.findOne({ operationId }).session(session);
      if (previous) {
        if (!previous.payloadHash) {
          throw error("La producción existente es anterior al control de idempotencia y no puede verificarse automáticamente", 409, "IDEMPOTENCY_LEGACY_UNVERIFIABLE");
        }
        if (previous.payloadHash !== payloadHash) {
          throw error("El operationId ya fue utilizado con un contenido diferente", 409, "OPERATION_ID_CONFLICT");
        }
        previous.$locals.idempotentReplay = true;
        result = previous;
        return;
      }

      const plan = await buildPlan(input.products, session, payload.productionMode);
      const actual = new Map();
      for (const line of plan.ingredients) {
        const override = overrides.get(line.ingredientId);
        let quantity = line.quantity, action = "ORIGINAL", note = "";
        if (override) {
          action = override.action;
          note = String(override.note || "").trim();
          if (!note) throw error(`Indicá el motivo de la excepción para ${line.name}`);
          if (action === "PARTIAL") {
            quantity = Number(override.actualQuantity);
            if (!Number.isFinite(quantity) || quantity < 0 || quantity > line.quantity) throw error(`Consumo real inválido para ${line.name}`);
          } else if (action === "OMITTED" || action === "SUBSTITUTED") quantity = 0;
          else if (action === "IGNORED_SHORTAGE") quantity = line.quantity;
          else throw error(`Acción inválida para ${line.name}`);
        }
        actual.set(line.ingredientId, { ...line, actualQuantity: round(quantity), action, note, replacementFor: null });
      }
      for (const id of overrides.keys()) if (!actual.has(id)) throw error("Una excepción apunta a un ingrediente que no forma parte de esta producción");

      for (const override of overrides.values()) {
        if (override.action !== "SUBSTITUTED") continue;
        if (!mongoose.isValidObjectId(override.replacementIngredientId)) throw error("Seleccioná un ingrediente sustituto");
        const replacement = await Ingredient.findOne({ _id: override.replacementIngredientId, isActive: true }).session(session);
        if (!replacement) throw error("El ingrediente sustituto no existe o está inactivo");
        const qty = Number(override.replacementQuantity);
        if (!Number.isFinite(qty) || qty <= 0) throw error("La cantidad del sustituto debe ser mayor que cero");
        const id = String(replacement._id);
        const existing = actual.get(id);
        if (existing) existing.actualQuantity = round(existing.actualQuantity + qty);
        else actual.set(id, { ingredientId: id, name: replacement.name, unit: replacement.unit, quantity: 0, actualQuantity: qty, action: "SUBSTITUTE", note: String(override.note || "").trim(), replacementFor: override.ingredientId });
      }

      const actualLines = [...actual.values()];
      const actualIds = actualLines.map(line => line.ingredientId);
      const [ingredientDocs, balanceDocs] = await Promise.all([
        Ingredient.find({ _id: { $in: actualIds }, isActive: true }).session(session).lean(),
        StockBalance.find({ itemType: "INGREDIENT", ingredient: { $in: actualIds } }).session(session).lean(),
      ]);
      const ingredientById = new Map(ingredientDocs.map(item => [String(item._id), item]));
      const balanceByIngredient = new Map(balanceDocs.map(item => [String(item.ingredient), item]));
      const snapshots = [];
      for (const line of actualLines) {
        const ingredient = ingredientById.get(String(line.ingredientId));
        if (!ingredient) throw error("Ingrediente inexistente o inactivo", 409);
        const balance = balanceByIngredient.get(String(ingredient._id));
        const available = balance ? Number(balance.quantity) : 0;
        if (line.actualQuantity > available + EPSILON && !allowNegativeStock) {
          throw error(`Stock insuficiente para ${ingredient.name}`, 409, "INSUFFICIENT_STOCK");
        }
        snapshots.push({
          ingredient: ingredient._id, ingredientNameSnapshot: ingredient.name,
          plannedQuantity: line.quantity, actualQuantity: line.actualQuantity,
          unit: ingredient.unit, action: line.action, replacementFor: line.replacementFor, note: line.note,
        });
      }

      const [production] = await Production.create([{
        operationId, payloadHash, products: plan.products, ingredients: snapshots, allowNegativeStock,
        notes: payload.notes, createdBy: actorId,
        producedAt: payload.producedAt ? new Date(payload.producedAt) : new Date(),
      }], { session });
      result = production;

      for (const line of snapshots) {
        if (line.actualQuantity <= EPSILON) continue;
        await applyProductionMovement({
          operationId, operationHash: payloadHash,
          lineKey: `ingredient-${line.ingredient}`,
          itemType: "INGREDIENT", itemId: line.ingredient,
          delta: -line.actualQuantity, unit: line.unit,
          movementType: "PRODUCTION_OUT", referenceId: production._id,
          actorId, allowNegativeStock, session,
        });
      }

      const activeProducts = await Product.find({ _id: { $in: plan.products.map(line => line.product) }, isActive: true }).session(session).lean();
      const activeProductIds = new Set(activeProducts.map(item => String(item._id)));
      for (const line of plan.products) {
        if (!activeProductIds.has(String(line.product))) throw error(`El producto "${line.productNameSnapshot}" ya no está disponible para inventario.`, 409, "PRODUCT_STOCK_REFERENCE_MISSING");
        const product = activeProducts.find(item => String(item._id) === String(line.product));
        const productInventoryUnit = product.inventoryUnit || "unidad";
        await applyProductionMovement({
          operationId, operationHash: payloadHash,
          lineKey: `product-${line.product}`,
          itemType: "PRODUCT", itemId: line.product,
          delta: line.quantity, unit: productInventoryUnit,
          movementType: "PRODUCTION_IN", referenceId: production._id,
          actorId, allowNegativeStock: true, session,
        });
      }
    }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
    return result;
  } catch (err) {
    if (err.code === 11000) {
      const existing = await Production.findOne({ operationId });
      if (existing?.payloadHash === payloadHash) {
        existing.$locals.idempotentReplay = true;
        return existing;
      }
      if (existing) throw error("El operationId ya fue utilizado con un contenido diferente", 409, "OPERATION_ID_CONFLICT");
    }
    throw err;
  } finally {
    await session.endSession();
  }
}

function makeMovement({
  operationId, operationHash, lineKey, itemType, itemId, delta, before,
  after, version, unit, movementType, referenceId, actorId,
}) {
  const payloadHash = hashPayload({
    operationHash, operationId, lineKey, itemType, itemId: String(itemId),
    delta, before, after, balanceVersion: version, unit, movementType,
    referenceId: String(referenceId), actorId: String(actorId),
  });
  return {
    operationId, lineKey, itemType,
    ingredient: itemType === "INGREDIENT" ? itemId : null,
    product: itemType === "PRODUCT" ? itemId : null,
    delta, quantityBefore: before, quantityAfter: after,
    balanceVersion: version, unit, movementType,
    referenceType: "PRODUCTION", referenceId,
    reason: `Producción ${operationId}`,
    status: "PENDING", createdBy: actorId, payloadHash,
  };
}


async function listProductions(limit = 50) {
  const safe = Math.min(Math.max(Number(limit) || 50, 1), 200);
  return Production.find().sort({ producedAt: -1 }).limit(safe)
    .populate("createdBy", "username")
    .populate("products.product", "name inventoryUnit")
    .populate("ingredients.ingredient", "name unit")
    .lean();
}

module.exports = { previewProduction, createProduction, listProductions, convert };
