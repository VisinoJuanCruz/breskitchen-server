const mongoose = require("mongoose");
const { Category } = require("../models/category");
const { Product } = require("../models/product");
const { Recipe } = require("../models/recipe");
const { RecipeVersion } = require("../models/recipeVersion");
const { RecipeOutput } = require("../models/recipeOutput");
const { RecipeVariant } = require("../models/recipeVariant");
const { Ingredient } = require("../models/ingredient");
const { StockBalance } = require("../models/stockBalance");
const { StockMovement } = require("../models/stockMovement");
const { StockAdjustment } = require("../models/stockAdjustment");

const publicProductFields =
  "name description category price discountRate ofer image carousel outstanding inventoryUnit";

const listCategories = async (req, res) => {
  try {
    const filter = req.user ? {} : { isActive: true };
    const categories = await Category.find(filter)
      .sort({ sortOrder: 1, name: 1 })
      .lean();
    return res.json(categories);
  } catch (error) {
    console.error("listCategories:", error);
    return res
      .status(500)
      .json({ error: "No se pudieron obtener las categorías" });
  }
};

const createCategory = async (req, res) => {
  try {
    const name = String(req.body.name || "").trim();
    if (!name)
      return res
        .status(400)
        .json({ error: "El nombre de la categoría es obligatorio" });
    const normalizedName = name
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
    const category = await Category.create({
      name,
      normalizedName,
      description: req.body.description || "",
      sortOrder: Number(req.body.sortOrder) || 0,
    });
    return res.status(201).json(category);
  } catch (error) {
    if (error.code === 11000)
      return res
        .status(409)
        .json({ error: "Ya existe una categoría con ese nombre" });
    console.error("createCategory:", error);
    return res.status(500).json({ error: "No se pudo crear la categoría" });
  }
};

const updateCategory = async (req, res) => {
  try {
    const category = await Category.findById(req.params.id);
    if (!category)
      return res.status(404).json({ error: "Categoría no encontrada" });
    if (req.body.name !== undefined)
      category.name = String(req.body.name).trim();
    if (req.body.description !== undefined)
      category.description = String(req.body.description);
    if (req.body.sortOrder !== undefined)
      category.sortOrder = Number(req.body.sortOrder);
    if (req.body.isActive !== undefined)
      category.isActive = Boolean(req.body.isActive);
    await category.save();
    return res.json(category);
  } catch (error) {
    if (error.code === 11000)
      return res
        .status(409)
        .json({ error: "Ya existe una categoría con ese nombre" });
    console.error("updateCategory:", error);
    return res
      .status(500)
      .json({ error: "No se pudo actualizar la categoría" });
  }
};

const listProducts = async (req, res) => {
  try {
    const filter = req.user ? {} : { isActive: true };
    if (req.query.ofer === "true") filter.ofer = true;
    const products = await Product.find(filter)
      .select(publicProductFields)
      .populate("category", "name slug")
      .sort({ name: 1 })
      .lean();
    return res.json(products);
  } catch (error) {
    console.error("listProducts:", error);
    return res
      .status(500)
      .json({ error: "No se pudieron obtener los productos" });
  }
};

const getProduct = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id))
    return res.status(400).json({ error: "ID de producto inválido" });
  try {
    const product = await Product.findById(req.params.id)
      .populate("category", "name slug")
      .lean();
    if (!product)
      return res.status(404).json({ error: "Producto no encontrado" });
    return res.json(product);
  } catch (error) {
    console.error("getProduct:", error);
    return res.status(500).json({ error: "No se pudo obtener el producto" });
  }
};

const createProduct = async (req, res) => {
  try {
    const { name, category } = req.body;
    if (!String(name || "").trim())
      return res.status(400).json({ error: "El nombre es obligatorio" });
    if (!mongoose.isValidObjectId(category))
      return res.status(400).json({ error: "Seleccioná una categoría válida" });
    const categoryExists = await Category.exists({
      _id: category,
      isActive: true,
    });
    if (!categoryExists)
      return res
        .status(400)
        .json({ error: "La categoría no existe o está archivada" });
    const product = await Product.create({
      name: String(name).trim(),
      description: req.body.description || "",
      category,
      price: Number(req.body.price ?? 0),
      discountRate: Number(req.body.discountRate ?? 0),
      ofer: Boolean(req.body.ofer),
      image: req.body.image || "",
      imagePublicId: req.body.imagePublicId || null,
      carousel: Boolean(req.body.carousel),
      outstanding: Boolean(req.body.outstanding),
      isActive: req.body.isActive !== false,
      inventoryUnit: req.body.inventoryUnit || "unidad",
    });
    return res
      .status(201)
      .json(await product.populate("category", "name slug"));
  } catch (error) {
    console.error("createProduct:", error);
    return res
      .status(400)
      .json({ error: error.message || "No se pudo crear el producto" });
  }
};

const updateProduct = async (req, res) => {
  try {
    const update = { ...req.body };
    delete update._id;
    delete update.legacyCakeId;
    if (update.name !== undefined) update.name = String(update.name).trim();
    if (update.category !== undefined) {
      if (
        !mongoose.isValidObjectId(update.category) ||
        !(await Category.exists({ _id: update.category, isActive: true }))
      ) {
        return res
          .status(400)
          .json({ error: "La categoría no existe o está archivada" });
      }
    }
    if (update.inventoryUnit !== undefined) {
      const validUnits = ["unidad", "porción", "kg", "g", "docena"];
      if (!validUnits.includes(update.inventoryUnit))
        return res.status(400).json({ error: "Unidad de inventario inválida" });
      const current = await Product.findById(req.params.id).select(
        "inventoryUnit legacyCakeId",
      );
      if (!current)
        return res.status(404).json({ error: "Producto no encontrado" });
      if (update.inventoryUnit !== (current.inventoryUnit || "unidad")) {
        const ids = [current._id, current.legacyCakeId].filter(Boolean);
        const [balanceExists, movementExists, adjustmentExists] =
          await Promise.all([
            StockBalance.exists({ itemType: "PRODUCT", product: { $in: ids } }),
            StockMovement.exists({
              itemType: "PRODUCT",
              product: { $in: ids },
            }),
            StockAdjustment.exists({
              itemType: "PRODUCT",
              product: { $in: ids },
            }),
          ]);
        if (balanceExists || movementExists || adjustmentExists)
          return res.status(409).json({
            error:
              "No se puede cambiar la unidad de inventario porque el producto ya tiene historial de stock.",
            code: "PRODUCT_INVENTORY_UNIT_LOCKED",
          });
      }
    }
    const product = await Product.findByIdAndUpdate(req.params.id, update, {
      new: true,
      runValidators: true,
    }).populate("category", "name slug");
    if (!product)
      return res.status(404).json({ error: "Producto no encontrado" });
    return res.json(product);
  } catch (error) {
    console.error("updateProduct:", error);
    return res
      .status(400)
      .json({ error: error.message || "No se pudo actualizar el producto" });
  }
};

const getRecipePayload = async (recipe) => {
  const version = await RecipeVersion.findOne({
    recipe: recipe._id,
    versionNumber: recipe.currentVersion,
  })
    .populate("ingredients.ingredient", "name unit unitPrice isActive")
    .lean();
  const outputs = version
    ? await RecipeOutput.find({ recipeVersion: version._id })
        .populate("product", "name inventoryUnit isActive")
        .lean()
    : [];
  return {
    ...recipe,
    version,
    ingredients: version?.ingredients || [],
    outputs,
  };
};

const listRecipes = async (req, res) => {
  try {
    const recipes = await Recipe.find({ isActive: true })
      .sort({ name: 1 })
      .lean();
    return res.json(await Promise.all(recipes.map(getRecipePayload)));
  } catch (error) {
    console.error("listRecipes:", error);
    return res
      .status(500)
      .json({ error: "No se pudieron obtener las recetas" });
  }
};

const getRecipe = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id))
    return res.status(400).json({ error: "ID de receta inválido" });
  try {
    const recipe = await Recipe.findById(req.params.id).lean();
    if (!recipe) return res.status(404).json({ error: "Receta no encontrada" });
    return res.json(await getRecipePayload(recipe));
  } catch (error) {
    console.error("getRecipe:", error);
    return res.status(500).json({ error: "No se pudo obtener la receta" });
  }
};

const validateRecipePayload = async (body) => {
  const name = String(body.name || "").trim();
  if (!name) throw new Error("El nombre de la receta es obligatorio");
  const ingredients = Array.isArray(body.ingredients) ? body.ingredients : [];
  if (!ingredients.length)
    throw new Error("La receta debe contener al menos un ingrediente");
  const ids = ingredients.map((item) => item.ingredient);
  if (ids.some((id) => !mongoose.isValidObjectId(id)))
    throw new Error("Hay ingredientes con identificadores inválidos");
  const uniqueIds = [...new Set(ids.map(String))];
  const activeCount = await Ingredient.countDocuments({
    _id: { $in: uniqueIds },
    isActive: { $ne: false },
  });
  if (activeCount !== uniqueIds.length)
    throw new Error("Hay ingredientes archivados o inexistentes");
  for (const item of ingredients) {
    if (!Number.isFinite(Number(item.quantity)) || Number(item.quantity) <= 0)
      throw new Error("Todas las cantidades deben ser mayores que cero");
  }
  const outputs = Array.isArray(body.outputs)
    ? body.outputs.filter((item) => item.product || item.quantity)
    : [];
  const validUnits = ["unidad", "porción", "kg", "g", "docena"];
  for (const output of outputs) {
    if (!mongoose.isValidObjectId(output.product))
      throw new Error("Uno de los productos de salida no es válido");
    if (
      !Number.isFinite(Number(output.quantity)) ||
      Number(output.quantity) <= 0 ||
      !validUnits.includes(output.unit)
    )
      throw new Error(
        "El rendimiento de cada producto debe tener una cantidad y unidad válidas",
      );
  }
  if (
    new Set(outputs.map((item) => String(item.product))).size !== outputs.length
  )
    throw new Error("No repitas un mismo producto en los rendimientos");
  const outputProducts = outputs.length
    ? await Product.find({
        _id: { $in: outputs.map((item) => item.product) },
        isActive: true,
      })
        .select("_id inventoryUnit")
        .lean()
    : [];
  if (outputProducts.length !== outputs.length)
    throw new Error(
      "Uno de los productos de salida no existe o está archivado",
    );
  const dimensions = {
    kg: "mass",
    g: "mass",
    unidad: "count",
    docena: "count",
    porción: "portion",
  };
  const productById = new Map(
    outputProducts.map((product) => [String(product._id), product]),
  );
  for (const output of outputs) {
    const product = productById.get(String(output.product));
    if (
      dimensions[product.inventoryUnit || "unidad"] !== dimensions[output.unit]
    )
      throw new Error(
        `La unidad de rendimiento no es compatible con el inventario de ${product.name || "un producto"}`,
      );
  }
  return { name, ingredients, outputs };
};

const persistRecipeVersion = async ({
  recipe,
  versionNumber,
  ingredients,
  outputs,
  actorId,
  changeNote,
  session = null,
}) => {
  const options = session ? { session } : {};

  try {
    const [version] = await RecipeVersion.create(
      [
        {
          recipe: recipe._id,
          versionNumber,
          ingredients,
          changeNote,
          createdBy: actorId || null,
        },
      ],
      options,
    );

    const [variant] = await RecipeVariant.create(
      [
        {
          recipeVersion: version._id,
          name: "Predeterminada",
          description: "Variante principal de la receta",
          ingredients,
          isDefault: true,
          isActive: true,
        },
      ],
      options,
    );

    if (outputs.length) {
      await RecipeOutput.insertMany(
        outputs.map((output) => ({
          recipeVersion: version._id,
          recipeVariant: variant._id,
          product: output.product,
          quantity: Number(output.quantity),
          unit: output.unit,
          name: output.name || "",
        })),
        options,
      );
    }

    return version;
  } catch (error) {
    // Cuando existe una transacción, MongoDB se encarga
    // de revertir todos los documentos.
    if (!session && typeof version !== "undefined") {
      await RecipeOutput.deleteMany({
        recipeVersion: version._id,
      });

      await RecipeVariant.deleteMany({
        recipeVersion: version._id,
      });

      await RecipeVersion.deleteOne({
        _id: version._id,
      });
    }

    throw error;
  }
};

const createRecipe = async (req, res) => {
  let recipe;
  try {
    const { name, ingredients, outputs } = await validateRecipePayload(
      req.body,
    );
    recipe = await Recipe.create({
      name,
      description: req.body.description || "",
      currentVersion: 1,
    });
    const version = await persistRecipeVersion({
      recipe,
      versionNumber: 1,
      ingredients,
      outputs,
      actorId: req.user?._id,
      changeNote: req.body.changeNote || "Creación inicial",
    });
    return res.status(201).json({ recipe, version });
  } catch (error) {
    if (recipe?._id) await Recipe.deleteOne({ _id: recipe._id });
    console.error("createRecipe:", error);
    return res
      .status(400)
      .json({ error: error.message || "No se pudo crear la receta" });
  }
};

const createRecipeVersion = async (req, res) => {
  const session = await mongoose.startSession();

  try {
    const recipeId = req.params.id;

    if (!mongoose.isValidObjectId(recipeId)) {
      return res.status(400).json({
        error: "ID de receta inválido",
      });
    }

    const recipeExists = await Recipe.findById(recipeId);

    if (!recipeExists) {
      return res.status(404).json({
        error: "Receta no encontrada",
      });
    }

    const { name, ingredients, outputs } = await validateRecipePayload({
      ...req.body,
      name: req.body.name || recipeExists.name,
    });

    let result;

    await session.withTransaction(async () => {
      const recipe = await Recipe.findById(recipeId).session(session);

      if (!recipe) {
        throw new Error("Receta no encontrada");
      }

      // Consultamos la última versión realmente existente.
      const latestVersion = await RecipeVersion.findOne({
        recipe: recipe._id,
      })
        .sort({ versionNumber: -1 })
        .session(session)
        .lean();

      const storedVersionNumber = latestVersion?.versionNumber || 0;
      const currentVersionNumber = Number(recipe.currentVersion) || 0;

      // Tomamos el mayor valor para evitar colisiones.
      const nextVersion =
        Math.max(storedVersionNumber, currentVersionNumber) + 1;

      // Actualizamos la receta dentro de la misma transacción.
      // El filtro también evita sobrescribir una actualización concurrente.
      const updatedRecipe = await Recipe.findOneAndUpdate(
        {
          _id: recipe._id,
          currentVersion: recipe.currentVersion,
        },
        {
          $set: {
            name,
            currentVersion: nextVersion,
            ...(req.body.description !== undefined
              ? { description: String(req.body.description) }
              : {}),
          },
        },
        {
          new: true,
          runValidators: true,
          session,
        },
      );

      if (!updatedRecipe) {
        throw new Error(
          "La receta fue modificada por otra operación. Volvé a intentar.",
        );
      }

      const version = await persistRecipeVersion({
        recipe: updatedRecipe,
        versionNumber: nextVersion,
        ingredients,
        outputs,
        actorId: req.user?._id,
        changeNote: req.body.changeNote || "Actualización de receta",
        session,
      });

      result = {
        recipe: updatedRecipe,
        version,
      };
    });

    return res.status(201).json(result);
  } catch (error) {
    console.error("createRecipeVersion:", error);

    return res.status(400).json({
      error: error.message || "No se pudo crear la versión",
    });
  } finally {
    await session.endSession();
  }
};

module.exports = {
  listCategories,
  createCategory,
  updateCategory,
  listProducts,
  getProduct,
  createProduct,
  updateProduct,
  listRecipes,
  getRecipe,
  createRecipe,
  createRecipeVersion,
};
