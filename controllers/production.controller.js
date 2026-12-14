const mongoose = require("mongoose");
const { Product } = require("../models/product");
const { Recipe } = require("../models/recipe");
const { Ingredient } = require("../models/ingredient");
const { ProductRecipe } = require("../models/productRecipe");
const service = require("../services/production.service");

async function configuration(req, res) {
  try {
    const [products, recipes, ingredients, mappings] = await Promise.all([
      Product.find({ isActive: true }).select("name").sort({ name: 1 }).lean(),
      Recipe.find({ isActive: true }).select("name baseQuantity baseUnit currentVersion").sort({ name: 1 }).lean(),
      Ingredient.find({ isActive: true }).select("name unit").sort({ name: 1 }).lean(),
      ProductRecipe.find({ isActive: true }).populate("product", "name").populate("recipe", "name baseQuantity baseUnit").populate("additionalIngredients.ingredient", "name unit").lean(),
    ]);
    res.json({ products, recipes, ingredients, mappings });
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
    if (recipe.baseUnit !== recipeUnit) return res.status(400).json({ error: "La unidad no coincide con la preparación base" });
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
  try { res.status(201).json({ success: true, production: await service.createProduction(req.body, req.user._id) }); }
  catch (err) { res.status(err.statusCode || 500).json({ error: err.message, code: err.code }); }
}

async function list(req, res) {
  try { res.json(await service.listProductions(req.query.limit)); }
  catch (err) { res.status(500).json({ error: "No se pudo consultar el historial" }); }
}

module.exports = { configuration, saveConfiguration, preview, create, list };
