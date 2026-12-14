const crypto = require("crypto");
const mongoose = require("mongoose");
const { Product } = require("../models/product");
const { Cake } = require("../models/cake");
const { Recipe } = require("../models/recipe");
const { RecipeVersion } = require("../models/recipeVersion");
const { Ingredient } = require("../models/ingredient");
const { ProductRecipe } = require("../models/productRecipe");
const { Production } = require("../models/production");
const { StockBalance } = require("../models/stockBalance");
const { StockMovement } = require("../models/stockMovement");

const EPSILON = 1e-8;
const round = (n) => Number(Number(n).toFixed(6));
const error = (message, statusCode = 400, code) => Object.assign(new Error(message), { statusCode, code });
const UNITS = { kg: ["g", 1000], g: ["g", 1], l: ["ml", 1000], ml: ["ml", 1], unidad: ["unidad", 1] };

function convert(value, from, to) {
  const a = UNITS[from], b = UNITS[to];
  if (!a || !b || a[0] !== b[0]) throw error(`Unidades incompatibles: ${from} → ${to}`, 400, "UNIT_MISMATCH");
  return round(Number(value) * a[1] / b[1]);
}

function normalizeRows(rows) {
  if (!Array.isArray(rows) || !rows.length) throw error("La producción debe incluir productos");
  const grouped = new Map();
  for (const row of rows) {
    if (!mongoose.isValidObjectId(row.productId)) throw error("Producto inválido");
    const quantity = Number(row.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10000) throw error("La cantidad debe ser un entero positivo");
    const id = String(row.productId);
    grouped.set(id, (grouped.get(id) || 0) + quantity);
  }
  return [...grouped].map(([productId, quantity]) => ({ productId, quantity }));
}

async function buildPlan(rows) {
  const products = normalizeRows(rows);
  const productIds = products.map(x => x.productId);
  const mappings = await ProductRecipe.find({ product: { $in: productIds }, isActive: true });
  const byProduct = new Map(mappings.map(x => [String(x.product), x]));
  const productSnapshots = [];
  const required = new Map();

  for (const row of products) {
    const product = await Product.findOne({ _id: row.productId, isActive: true }).lean();
    if (!product) throw error("Producto inexistente o inactivo", 404, "PRODUCT_NOT_FOUND");
    const mapping = byProduct.get(String(product._id));
    if (!mapping) throw error(`El producto "${product.name}" no tiene una receta asignada`, 409, "PRODUCT_RECIPE_MISSING");

    const recipe = await Recipe.findOne({ _id: mapping.recipe, isActive: true }).lean();
    if (!recipe) throw error(`La preparación base de "${product.name}" no existe o está inactiva`, 409);
    const baseQuantity = Number(recipe.baseQuantity);
    const baseUnit = recipe.baseUnit;
    if (!Number.isFinite(baseQuantity) || baseQuantity <= 0 || !["g", "ml", "unidad"].includes(baseUnit)) {
      throw error(`Configurá cantidad y unidad base en la receta "${recipe.name}"`, 409, "RECIPE_BASE_NOT_CONFIGURED");
    }
    if (mapping.recipeUnit !== baseUnit) throw error("La unidad de consumo no coincide con la unidad base de la receta", 409);

    const version = await RecipeVersion.findOne({ recipe: recipe._id, versionNumber: recipe.currentVersion })
      .populate("ingredients.ingredient", "name unit isActive").lean();
    if (!version) throw error(`La receta "${recipe.name}" no tiene versión vigente`, 409);

    productSnapshots.push({
      product: product._id, productNameSnapshot: product.name, quantity: row.quantity,
      recipe: recipe._id, recipeNameSnapshot: recipe.name, recipeVersion: version.versionNumber,
      recipeBaseQuantity: baseQuantity, recipeBaseUnit: baseUnit,
      recipeConsumptionPerProduct: mapping.recipeConsumption,
    });

    const multiplier = (Number(mapping.recipeConsumption) * row.quantity) / baseQuantity;
    for (const line of version.ingredients || []) {
      const ingredient = line.ingredient;
      if (!ingredient || ingredient.isActive === false) throw error("La receta contiene un ingrediente inexistente o inactivo", 409);
      const sourceUnit = line.quantityUnit || ingredient.unit;
      const quantity = convert(Number(line.quantity) * multiplier, sourceUnit, ingredient.unit);
      addRequired(required, ingredient, quantity, "RECIPE");
    }

    for (const extra of mapping.additionalIngredients || []) {
      const ingredient = await Ingredient.findOne({ _id: extra.ingredient, isActive: true }).lean();
      if (!ingredient) throw error("Ingrediente adicional inexistente o inactivo", 409);
      addRequired(required, ingredient, convert(Number(extra.quantity) * row.quantity, extra.unit, ingredient.unit), "ADDITIONAL");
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
  const results = [];
  for (const line of lines) {
    const balance = await StockBalance.findOne({ itemType: "INGREDIENT", ingredient: line.ingredientId }).lean();
    const available = balance ? Number(balance.quantity) : 0;
    const missing = round(Math.max(0, line.quantity - available));
    results.push({ ...line, available, missing });
  }
  return results;
}

async function previewProduction(input) {
  const plan = await buildPlan(input.products);
  const ingredients = await readBalances(plan.ingredients);
  return { ...plan, ingredients, shortages: ingredients.filter(x => x.missing > EPSILON).map(({ ingredientId, name, quantity, available, missing, unit }) => ({ ingredientId, name, required: quantity, available, missing, unit })) };
}

function validateOverrides(overrides) {
  if (overrides === undefined) return new Map();
  if (!Array.isArray(overrides)) throw error("overrides debe ser una lista");
  const map = new Map();
  for (const item of overrides) {
    if (!mongoose.isValidObjectId(item.ingredientId) || map.has(String(item.ingredientId))) throw error("Ingrediente de excepción inválido o duplicado");
    map.set(String(item.ingredientId), item);
  }
  return map;
}

async function createProduction(input, actorId) {
  const operationId = String(input.operationId || "").trim();
  if (!operationId || operationId.length > 120) throw error("operationId es obligatorio (máximo 120 caracteres)");
  if (!mongoose.isValidObjectId(actorId)) throw error("Usuario inválido", 401);
  const overrides = validateOverrides(input.overrides);
  const allowNegativeStock = input.allowNegativeStock === true;
  const session = await mongoose.startSession();
  let result;

  try {
    await session.withTransaction(async () => {
      const previous = await Production.findOne({ operationId }).session(session);
      if (previous) { result = previous; return; }

      const plan = await buildPlan(input.products);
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

      const snapshots = [];
      for (const line of actual.values()) {
        const ingredient = await Ingredient.findOne({ _id: line.ingredientId, isActive: true }).session(session);
        if (!ingredient) throw error("Ingrediente inexistente o inactivo", 409);
        const balance = await StockBalance.findOne({ itemType: "INGREDIENT", ingredient: ingredient._id }).session(session);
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
        operationId, products: plan.products, ingredients: snapshots, allowNegativeStock,
        notes: String(input.notes || "").trim(), createdBy: actorId,
        producedAt: input.producedAt ? new Date(input.producedAt) : new Date(),
      }], { session });
      result = production;

      const movements = [];
      for (const line of snapshots) {
        if (line.actualQuantity <= EPSILON) continue;
        const before = await StockBalance.findOne({ itemType: "INGREDIENT", ingredient: line.ingredient }).session(session);
        const beforeQty = before ? Number(before.quantity) : 0;
        const afterQty = round(beforeQty - line.actualQuantity);
        if (afterQty < -EPSILON && !allowNegativeStock) throw error(`El stock de ${line.ingredientNameSnapshot} cambió durante la confirmación`, 409, "STOCK_RACE");
        const updated = await StockBalance.findOneAndUpdate(
          { itemType: "INGREDIENT", ingredient: line.ingredient, ...(before ? { version: before.version, quantity: before.quantity } : { quantity: { $exists: false } }) },
          { $set: { quantity: afterQty, unit: line.unit, itemType: "INGREDIENT", ingredient: line.ingredient, product: null }, $inc: { version: 1 } },
          { new: true, upsert: !before, session, setDefaultsOnInsert: true },
        );
        if (!updated) throw error(`Conflicto concurrente de stock: ${line.ingredientNameSnapshot}`, 409, "STOCK_RACE");
        movements.push(makeMovement({ operationId, lineKey: `ingredient-${line.ingredient}`, itemType: "INGREDIENT", ingredient: line.ingredient, product: null, delta: -line.actualQuantity, before: beforeQty, after: afterQty, version: updated.version, unit: line.unit, movementType: "PRODUCTION_OUT", production, actorId }));
      }

      for (const line of plan.products) {
        // StockBalance y StockMovement todavía usan ref Cake. La migración de catálogo
        // conserva IDs; verificamos la contraparte para evitar referencias colgantes.
        const legacyCake = await Cake.findById(line.product).session(session);
        if (!legacyCake) throw error(`El producto "${line.productNameSnapshot}" no tiene contraparte Cake para inventario. Migrá catálogo/inventario antes de producir.`, 409, "LEGACY_PRODUCT_STOCK_REFERENCE");
        const before = await StockBalance.findOne({ itemType: "PRODUCT", product: line.product }).session(session);
        const beforeQty = before ? Number(before.quantity) : 0;
        const afterQty = round(beforeQty + line.quantity);
        const updated = await StockBalance.findOneAndUpdate(
          { itemType: "PRODUCT", product: line.product, ...(before ? { version: before.version, quantity: before.quantity } : { quantity: { $exists: false } }) },
          { $set: { quantity: afterQty, unit: "unidad", itemType: "PRODUCT", product: line.product, ingredient: null }, $inc: { version: 1 } },
          { new: true, upsert: !before, session, setDefaultsOnInsert: true },
        );
        if (!updated) throw error(`Conflicto concurrente de stock: ${line.productNameSnapshot}`, 409, "STOCK_RACE");
        movements.push(makeMovement({ operationId, lineKey: `product-${line.product}`, itemType: "PRODUCT", ingredient: null, product: line.product, delta: line.quantity, before: beforeQty, after: afterQty, version: updated.version, unit: "unidad", movementType: "PRODUCTION_IN", production, actorId }));
      }
      if (movements.length) await StockMovement.create(movements, { session, ordered: true });
    }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
    return result;
  } catch (err) {
    if (err.code === 11000) {
      const existing = await Production.findOne({ operationId });
      if (existing) return existing;
    }
    throw err;
  } finally {
    await session.endSession();
  }
}

function makeMovement({ operationId, lineKey, itemType, ingredient, product, delta, before, after, version, unit, movementType, production, actorId }) {
  const payload = JSON.stringify({ operationId, lineKey, delta, unit });
  return {
    operationId, lineKey, itemType, ingredient, product, delta,
    quantityBefore: before, quantityAfter: after, balanceVersion: version,
    unit, movementType, referenceType: "PRODUCTION", referenceId: production._id,
    reason: `Producción ${operationId}`, status: "CONFIRMED",
    createdBy: actorId, payloadHash: crypto.createHash("sha256").update(payload).digest("hex"),
  };
}

async function listProductions(limit = 50) {
  const safe = Math.min(Math.max(Number(limit) || 50, 1), 200);
  return Production.find().sort({ producedAt: -1 }).limit(safe).populate("createdBy", "username").lean();
}

module.exports = { previewProduction, createProduction, listProductions, convert };
