const mongoose = require("mongoose");
const { Product } = require("../models/product");
const { Recipe } = require("../models/recipe");
const { Ingredient } = require("../models/ingredient");
const { ProductRecipe } = require("../models/productRecipe");
const { Cake } = require("../models/cake");
const { RecipeVersion } = require("../models/recipeVersion");
const { RecipeOutput } = require("../models/recipeOutput");
const { RecipeVariant } = require("../models/recipeVariant");
const service = require("../services/production.service");

async function configuration(req, res) {
  try {
    const [products, recipeDocs, ingredients, mappings] = await Promise.all([
      Product.find({ isActive: true }).select("name inventoryUnit").sort({ name: 1 }).lean(),
      Recipe.find({ isActive: true }).select("name baseQuantity baseUnit currentVersion legacyCakeId").sort({ name: 1 }).lean(),
      Ingredient.find({ isActive: true, canBeUsedInRecipes: { $ne: false } }).select("name unit").sort({ name: 1 }).lean(),
      ProductRecipe.find({ isActive: true }).populate("product", "name inventoryUnit").populate("recipe", "name baseQuantity baseUnit legacyCakeId").populate("additionalIngredients.ingredient", "name unit").lean(),
    ]);
    const legacyIds = recipeDocs.filter(recipe => recipe.legacyCakeId).map(recipe => recipe.legacyCakeId);
    const cakes = legacyIds.length ? await Cake.find({ _id: { $in: legacyIds } }).select("yieldQuantity yieldUnit").lean() : [];
    const cakeById = new Map(cakes.map(cake => [String(cake._id), cake]));
    const recipes = recipeDocs.map(recipe => {
      const cake = cakeById.get(String(recipe.legacyCakeId));
      const units = { kg: ["g", 1000], g: ["g", 1], l: ["ml", 1000], ml: ["ml", 1], unidad: ["unidad", 1], porción: ["unidad", 1], docena: ["unidad", 12] };
      const legacy = cake && units[cake.yieldUnit || "unidad"];
      return {
        ...recipe,
        baseQuantity: Number(recipe.baseQuantity) > 0 ? recipe.baseQuantity : (legacy ? Number(cake.yieldQuantity || 1) * legacy[1] : null),
        baseUnit: recipe.baseUnit || legacy?.[0] || null,
        baseUnitSource: recipe.baseUnit ? "recipe" : (legacy ? "legacy-cake" : null),
      };
    });
    const currentVersions = recipeDocs.map(recipe => ({ recipeId: recipe._id, versionNumber: recipe.currentVersion }));
    const versions = currentVersions.length ? await RecipeVersion.find({ $or: currentVersions.map(item => ({ recipe: item.recipeId, versionNumber: item.versionNumber })) }).select("_id recipe").lean() : [];
    const versionIds = versions.map(version => version._id);
    const [outputs, variants] = versionIds.length ? await Promise.all([
      RecipeOutput.find({ recipeVersion: { $in: versionIds } }).select("recipeVersion recipeVariant product quantity unit name").populate("product", "name inventoryUnit").lean(),
      RecipeVariant.find({ recipeVersion: { $in: versionIds }, isActive: true }).select("recipeVersion isDefault").lean(),
    ]) : [[], []];
    const defaultVariantIds = new Map(variants.filter(variant => variant.isDefault).map(variant => [String(variant.recipeVersion), String(variant._id)]));
    const versionById = new Map(versions.map(version => [String(version._id), version]));
    const outputsByRecipe = new Map();
    for (const output of outputs) {
      const version = versionById.get(String(output.recipeVersion));
      if (!version) continue;
      const defaultVariantId = defaultVariantIds.get(String(output.recipeVersion));
      if (output.recipeVariant && (!defaultVariantId || String(output.recipeVariant) !== defaultVariantId)) continue;
      const recipeId = String(version.recipe);
      if (!outputsByRecipe.has(recipeId)) outputsByRecipe.set(recipeId, []);
      outputsByRecipe.get(recipeId).push(output);
    }
    const recipesWithOutputs = recipes.map(recipe => ({ ...recipe, outputs: outputsByRecipe.get(String(recipe._id)) || [] }));
    const recipeById = new Map(recipesWithOutputs.map(recipe => [String(recipe._id), recipe]));
    const enrichedMappings = mappings.map(mapping => ({
      ...mapping,
      recipe: mapping.recipe ? { ...mapping.recipe, ...(recipeById.get(String(mapping.recipe._id)) || {}) } : mapping.recipe,
    }));
    const producibleProductIds = new Set([
      ...enrichedMappings.map(mapping => String(mapping.product?._id || mapping.product)),
      ...outputs.map(output => String(output.product?._id || output.product)),
    ]);
    const productsWithProductionFlag = products.map(product => ({
      ...product,
      canProduce: producibleProductIds.has(String(product._id)),
    }));
    res.json({ products: productsWithProductionFlag, recipes: recipesWithOutputs, ingredients, mappings: enrichedMappings });
  } catch (err) { res.status(500).json({ error: "No se pudo cargar la configuración" }); }
}

async function saveConfiguration(req, res) {
  try {
    const { productId, recipeId, recipeConsumption, recipeUnit, additionalIngredients = [] } = req.body;
    if (!mongoose.isValidObjectId(productId) || !mongoose.isValidObjectId(recipeId)) return res.status(400).json({ error: "Producto o receta inválidos" });
    const consumption = Number(recipeConsumption);
    if (!Number.isFinite(consumption) || consumption <= 0 || !["g", "ml", "unidad"].includes(recipeUnit)) return res.status(400).json({ error: "Consumo o unidad inválidos" });
    if (!Array.isArray(additionalIngredients)) return res.status(400).json({ error: "additionalIngredients debe ser una lista" });
    const [product, recipe] = await Promise.all([
      Product.findOne({ _id: productId, isActive: true }),
      Recipe.findOne({ _id: recipeId, isActive: true }),
    ]);
    if (!product || !recipe) return res.status(404).json({ error: "Producto o receta no encontrados" });
    let resolvedBaseUnit = recipe.baseUnit;
    if (!resolvedBaseUnit && recipe.legacyCakeId) {
      const cake = await Cake.findById(recipe.legacyCakeId).select("yieldUnit").lean();
      const legacyUnits = { kg: "g", g: "g", l: "ml", ml: "ml", unidad: "unidad", porción: "unidad", docena: "unidad" };
      resolvedBaseUnit = legacyUnits[cake?.yieldUnit || "unidad"] || null;
    }
    if (resolvedBaseUnit !== recipeUnit) return res.status(400).json({ error: `La unidad no coincide con el rendimiento de la receta (${resolvedBaseUnit || "sin configurar"})` });
    for (const item of additionalIngredients) {
      if (!mongoose.isValidObjectId(item.ingredient) || !Number.isFinite(Number(item.quantity)) || Number(item.quantity) <= 0 || !["g", "ml", "unidad"].includes(item.unit)) return res.status(400).json({ error: "Ingrediente adicional inválido" });
    }
    const mapping = await ProductRecipe.findOneAndUpdate(
      { product: productId },
      { $set: { recipe: recipeId, recipeConsumption: consumption, recipeUnit, additionalIngredients, isActive: true, updatedBy: req.user._id }, $setOnInsert: { createdBy: req.user._id } },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    );
    res.json(mapping);
  } catch (err) { res.status(err.statusCode || 400).json({ error: err.message || "No se pudo guardar la configuración" }); }
}

async function preview(req, res) {
  try { res.json(await service.previewProduction(req.body)); }
  catch (err) { res.status(err.statusCode || 500).json({ error: err.message, code: err.code }); }
}

async function create(req, res) {
  try {
    const production = await service.createProduction(req.body, req.user._id);
    const replayed = production?.$locals?.idempotentReplay === true;
    res.status(replayed ? 200 : 201).json({ success: true, production, replayed });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message, code: err.code });
  }
}

async function list(req, res) {
  try { res.json(await service.listProductions(req.query.limit)); }
  catch (err) { res.status(500).json({ error: "No se pudo consultar el historial" }); }
}

module.exports = { configuration, saveConfiguration, preview, create, list };
