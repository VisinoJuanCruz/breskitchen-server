const mongoose = require("mongoose");
const { Category } = require("../models/category");
const { Product } = require("../models/product");
const { Recipe } = require("../models/recipe");
const { RecipeVersion } = require("../models/recipeVersion");
const { RecipeOutput } = require("../models/recipeOutput");
const { Ingredient } = require("../models/ingredient");

const publicProductFields = "name description category price discountRate ofer image carousel outstanding";

const listCategories = async (req, res) => {
  try {
    const filter = req.user ? {} : { isActive: true };
    const categories = await Category.find(filter).sort({ sortOrder: 1, name: 1 }).lean();
    return res.json(categories);
  } catch (error) {
    console.error("listCategories:", error);
    return res.status(500).json({ error: "No se pudieron obtener las categorías" });
  }
};

const createCategory = async (req, res) => {
  try {
    const name = String(req.body.name || "").trim();
    if (!name) return res.status(400).json({ error: "El nombre de la categoría es obligatorio" });
    const normalizedName = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const category = await Category.create({ name, normalizedName, description: req.body.description || "", sortOrder: Number(req.body.sortOrder) || 0 });
    return res.status(201).json(category);
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ error: "Ya existe una categoría con ese nombre" });
    console.error("createCategory:", error);
    return res.status(500).json({ error: "No se pudo crear la categoría" });
  }
};

const updateCategory = async (req, res) => {
  try {
    const category = await Category.findById(req.params.id);
    if (!category) return res.status(404).json({ error: "Categoría no encontrada" });
    if (req.body.name !== undefined) category.name = String(req.body.name).trim();
    if (req.body.description !== undefined) category.description = String(req.body.description);
    if (req.body.sortOrder !== undefined) category.sortOrder = Number(req.body.sortOrder);
    if (req.body.isActive !== undefined) category.isActive = Boolean(req.body.isActive);
    await category.save();
    return res.json(category);
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ error: "Ya existe una categoría con ese nombre" });
    console.error("updateCategory:", error);
    return res.status(500).json({ error: "No se pudo actualizar la categoría" });
  }
};

const listProducts = async (req, res) => {
  try {
    const filter = req.user ? {} : { isActive: true };
    if (req.query.ofer === "true") filter.ofer = true;
    const products = await Product.find(filter).select(publicProductFields).populate("category", "name slug").sort({ name: 1 }).lean();
    return res.json(products);
  } catch (error) {
    console.error("listProducts:", error);
    return res.status(500).json({ error: "No se pudieron obtener los productos" });
  }
};

const getProduct = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: "ID de producto inválido" });
  try {
    const product = await Product.findById(req.params.id).populate("category", "name slug").lean();
    if (!product) return res.status(404).json({ error: "Producto no encontrado" });
    return res.json(product);
  } catch (error) {
    console.error("getProduct:", error);
    return res.status(500).json({ error: "No se pudo obtener el producto" });
  }
};

const createProduct = async (req, res) => {
  try {
    const { name, category } = req.body;
    if (!String(name || "").trim()) return res.status(400).json({ error: "El nombre es obligatorio" });
    if (!mongoose.isValidObjectId(category)) return res.status(400).json({ error: "Seleccioná una categoría válida" });
    const categoryExists = await Category.exists({ _id: category, isActive: true });
    if (!categoryExists) return res.status(400).json({ error: "La categoría no existe o está archivada" });
    const product = await Product.create({
      name: String(name).trim(), description: req.body.description || "", category,
      price: Number(req.body.price ?? 0), discountRate: Number(req.body.discountRate ?? 0),
      ofer: Boolean(req.body.ofer), image: req.body.image || "", imagePublicId: req.body.imagePublicId || null,
      carousel: Boolean(req.body.carousel), outstanding: Boolean(req.body.outstanding), isActive: req.body.isActive !== false,
    });
    return res.status(201).json(await product.populate("category", "name slug"));
  } catch (error) {
    console.error("createProduct:", error);
    return res.status(400).json({ error: error.message || "No se pudo crear el producto" });
  }
};

const updateProduct = async (req, res) => {
  try {
    const update = { ...req.body };
    delete update._id;
    delete update.legacyCakeId;
    if (update.name !== undefined) update.name = String(update.name).trim();
    if (update.category !== undefined) {
      if (!mongoose.isValidObjectId(update.category) || !(await Category.exists({ _id: update.category, isActive: true }))) {
        return res.status(400).json({ error: "La categoría no existe o está archivada" });
      }
    }
    const product = await Product.findByIdAndUpdate(req.params.id, update, { new: true, runValidators: true }).populate("category", "name slug");
    if (!product) return res.status(404).json({ error: "Producto no encontrado" });
    return res.json(product);
  } catch (error) {
    console.error("updateProduct:", error);
    return res.status(400).json({ error: error.message || "No se pudo actualizar el producto" });
  }
};

const listRecipes = async (req, res) => {
  try {
    const recipes = await Recipe.find({ isActive: true }).sort({ name: 1 }).lean();
    const result = await Promise.all(recipes.map(async (recipe) => {
      const version = await RecipeVersion.findOne({ recipe: recipe._id, versionNumber: recipe.currentVersion })
        .populate("ingredients.ingredient", "name unit unitPrice")
        .lean();
      const outputs = version ? await RecipeOutput.find({ recipeVersion: version._id }).populate("product", "name").lean() : [];
      return { ...recipe, version, outputs };
    }));
    return res.json(result);
  } catch (error) {
    console.error("listRecipes:", error);
    return res.status(500).json({ error: "No se pudieron obtener las recetas" });
  }
};

const createRecipe = async (req, res) => {
  try {
    const name = String(req.body.name || "").trim();
    const ingredients = Array.isArray(req.body.ingredients) ? req.body.ingredients : [];
    if (!name) return res.status(400).json({ error: "El nombre de la receta es obligatorio" });
    if (!ingredients.length) return res.status(400).json({ error: "La receta debe contener al menos un ingrediente" });
    const ids = ingredients.map((item) => item.ingredient);
    if (ids.some((id) => !mongoose.isValidObjectId(id))) return res.status(400).json({ error: "Hay ingredientes con identificadores inválidos" });
    const activeCount = await Ingredient.countDocuments({ _id: { $in: [...new Set(ids.map(String))] }, isActive: { $ne: false } });
    if (activeCount !== new Set(ids.map(String)).size) return res.status(400).json({ error: "Hay ingredientes archivados o inexistentes" });

    const outputs = Array.isArray(req.body.outputs) ? req.body.outputs : [];
    for (const output of outputs) {
      if (!mongoose.isValidObjectId(output.product) || !(await Product.exists({ _id: output.product }))) {
        return res.status(400).json({ error: "Uno de los productos de salida no existe" });
      }
      if (!Number.isFinite(Number(output.quantity)) || Number(output.quantity) <= 0) {
        return res.status(400).json({ error: "El rendimiento de cada salida debe ser mayor que cero" });
      }
    }

    const recipe = await Recipe.create({ name, description: req.body.description || "", currentVersion: 1 });
    try {
      const version = await RecipeVersion.create({ recipe: recipe._id, versionNumber: 1, ingredients, changeNote: req.body.changeNote || "Creación inicial", createdBy: req.user?._id || null });
      for (const output of outputs) {
        await RecipeOutput.create({ recipeVersion: version._id, product: output.product, quantity: Number(output.quantity), unit: output.unit, name: output.name || "" });
      }
      return res.status(201).json({ recipe, version });
    } catch (error) {
      const versionIds = await RecipeVersion.find({ recipe: recipe._id }).distinct("_id");
      await RecipeOutput.deleteMany({ recipeVersion: { $in: versionIds } });
      await RecipeVersion.deleteMany({ _id: { $in: versionIds } });
      await Recipe.deleteOne({ _id: recipe._id });
      throw error;
    }
  } catch (error) {
    console.error("createRecipe:", error);
    return res.status(400).json({ error: error.message || "No se pudo crear la receta" });
  }
};

const createRecipeVersion = async (req, res) => {
  try {
    const recipe = await Recipe.findById(req.params.id);
    if (!recipe) return res.status(404).json({ error: "Receta no encontrada" });
    const ingredients = Array.isArray(req.body.ingredients) ? req.body.ingredients : null;
    if (!ingredients?.length) return res.status(400).json({ error: "La nueva versión debe contener ingredientes" });
    const ids = ingredients.map((item) => item.ingredient);
    if (ids.some((id) => !mongoose.isValidObjectId(id))) return res.status(400).json({ error: "Hay ingredientes con identificadores inválidos" });
    const uniqueIds = [...new Set(ids.map(String))];
    const activeCount = await Ingredient.countDocuments({ _id: { $in: uniqueIds }, isActive: { $ne: false } });
    if (activeCount !== uniqueIds.length) return res.status(400).json({ error: "Hay ingredientes archivados o inexistentes" });

    const outputs = Array.isArray(req.body.outputs) ? req.body.outputs : [];
    for (const output of outputs) {
      if (!mongoose.isValidObjectId(output.product) || !(await Product.exists({ _id: output.product }))) return res.status(400).json({ error: "Uno de los productos de salida no existe" });
      if (!Number.isFinite(Number(output.quantity)) || Number(output.quantity) <= 0) return res.status(400).json({ error: "El rendimiento de cada salida debe ser mayor que cero" });
    }
    const nextVersion = recipe.currentVersion + 1;
    const version = await RecipeVersion.create({ recipe: recipe._id, versionNumber: nextVersion, ingredients, changeNote: req.body.changeNote || "Actualización de receta", createdBy: req.user?._id || null });
    try {
      for (const output of outputs) {
        await RecipeOutput.create({ recipeVersion: version._id, product: output.product, quantity: Number(output.quantity), unit: output.unit, name: output.name || "" });
      }
      recipe.currentVersion = nextVersion;
      await recipe.save();
      return res.status(201).json({ recipe, version });
    } catch (error) {
      await RecipeOutput.deleteMany({ recipeVersion: version._id });
      await RecipeVersion.deleteOne({ _id: version._id });
      throw error;
    }
  } catch (error) {
    console.error("createRecipeVersion:", error);
    return res.status(400).json({ error: error.message || "No se pudo crear la versión" });
  }
};

module.exports = { listCategories, createCategory, updateCategory, listProducts, getProduct, createProduct, updateProduct, listRecipes, createRecipe, createRecipeVersion };
