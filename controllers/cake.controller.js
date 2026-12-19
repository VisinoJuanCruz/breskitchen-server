const { Cake } = require("../models/cake");
const { StockBalance } = require("../models/stockBalance");
const { StockMovement } = require("../models/stockMovement");
const { StockAdjustment } = require("../models/stockAdjustment");
const { Product } = require("../models/product");
const mongoose = require("mongoose");
const cakeRepository = require("../repositories/cake.repository");
const costService = require("../services/cost.service");
const cloudinaryService = require("../services/cloudinary.service");

const parseIngredients = (ingredients) => {
  if (typeof ingredients === "string") {
    return JSON.parse(ingredients);
  }

  if (Array.isArray(ingredients)) {
    return ingredients;
  }

  throw new Error("Formato de ingredientes inválido");
};

const PUBLIC_CAKE_FIELDS = [
  "name",
  "description",
  "category",
  "price",
  "discountRate",
  "ofer",
  "image",
  "carousel",
  "outstanding",
  "yieldQuantity",
  "yieldUnit",
  "yieldName",
].join(" ");

// Catálogo público: nunca incluye ingredientes, costos ni datos internos.
const getAll = async (req, res) => {
  try {
    const cakes = await Cake.find()
      .select(PUBLIC_CAKE_FIELDS)
      .sort({ name: 1 })
      .lean();

    return res.status(200).json(cakes);
  } catch (error) {
    console.error("Error al obtener el catálogo público:", error);
    return res.status(500).json({ error: "Error al obtener los productos" });
  }
};

// Endpoint privado para el panel de gestión de recetas y costos.
const getAllAdmin = async (req, res) => {
  try {
    const recipes = await cakeRepository.findAll();
    const recipesWithCosts = recipes.map((recipe) =>
      costService.calculateRecipeCost(recipe),
    );

    return res.status(200).json(recipesWithCosts);
  } catch (error) {
    console.error("Error al obtener las recetas administrativas:", error);
    return res.status(500).json({ error: "Error al obtener las recetas" });
  }
};

const getAllOfer = async (req, res) => {
  try {
    const cakes = await Cake.find({ ofer: true })
      .select(PUBLIC_CAKE_FIELDS)
      .sort({ name: 1 })
      .lean();

    return res.status(200).json(cakes);
  } catch (error) {
    console.error("Error al obtener las ofertas:", error);
    return res.status(500).json({ error: "Error al obtener las ofertas" });
  }
};

const UPDATEABLE_CAKE_FIELDS = new Set([
  "name",
  "description",
  "category",
  "price",
  "discountRate",
  "ofer",
  "carousel",
  "outstanding",
  "ingredients",
  "yieldQuantity",
  "yieldUnit",
  "yieldName",
]);

const VALID_STAGES = [
  "masa",
  "bizcochuelo",
  "relleno",
  "salsa",
  "cobertura",
  "decoracion",
  "terminacion",
  "otro",
  "default",
];
const VALID_INGREDIENT_UNITS = ["kg", "g", "l", "ml", "unidad"];
const VALID_YIELD_UNITS = ["unidad", "porción", "kg", "g", "docena"];

const parseBoolean = (value, fieldName) => {
  if (value === true || value === "true" || value === "1" || value === 1)
    return true;
  if (value === false || value === "false" || value === "0" || value === 0)
    return false;
  throw Object.assign(new Error(`${fieldName} debe ser booleano`), {
    statusCode: 400,
  });
};

const parseNonNegativeNumber = (
  value,
  fieldName,
  { allowZero = true } = {},
) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || (!allowZero && parsed === 0)) {
    throw Object.assign(new Error(`${fieldName} debe ser un número válido`), {
      statusCode: 400,
    });
  }
  return parsed;
};

const normalizeRecipeIngredients = (value) => {
  const ingredients = parseIngredients(value);
  if (!Array.isArray(ingredients) || ingredients.length === 0) {
    throw Object.assign(
      new Error("La receta debe contener al menos un ingrediente"),
      { statusCode: 400 },
    );
  }

  return ingredients.map((item, index) => {
    if (!item || typeof item !== "object") {
      throw Object.assign(
        new Error(`Ingrediente inválido en la posición ${index + 1}`),
        { statusCode: 400 },
      );
    }
    if (!mongoose.isValidObjectId(item.ingredient)) {
      throw Object.assign(
        new Error(`Identificador inválido para el ingrediente ${index + 1}`),
        { statusCode: 400 },
      );
    }
    const quantity = Number(item.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw Object.assign(
        new Error(`Cantidad inválida para el ingrediente ${index + 1}`),
        { statusCode: 400 },
      );
    }
    const stage = item.stage ?? "default";
    if (!VALID_STAGES.includes(stage)) {
      throw Object.assign(
        new Error(`Etapa inválida para el ingrediente ${index + 1}`),
        { statusCode: 400 },
      );
    }
    const normalized = {
      ingredient: item.ingredient,
      quantity,
      stage,
    };
    if (item.quantityUnit !== undefined && item.quantityUnit !== "") {
      if (!VALID_INGREDIENT_UNITS.includes(item.quantityUnit)) {
        throw Object.assign(
          new Error(`Unidad inválida para el ingrediente ${index + 1}`),
          { statusCode: 400 },
        );
      }
      normalized.quantityUnit = item.quantityUnit;
    }
    return normalized;
  });
};

const updateOne = async (req, res) => {
  const cakeId = req.params.id;
  let uploadedPublicId = null;

  try {
    if (!mongoose.isValidObjectId(cakeId)) {
      return res
        .status(400)
        .json({ error: "Identificador de receta inválido" });
    }

    const unexpectedFields = Object.keys(req.body || {}).filter(
      (field) => !UPDATEABLE_CAKE_FIELDS.has(field),
    );
    if (unexpectedFields.length) {
      return res.status(400).json({
        error: "La solicitud contiene campos no modificables",
        fields: unexpectedFields,
      });
    }

    const existingCake = await Cake.findById(cakeId);
    if (!existingCake) {
      return res.status(404).json({ error: "Receta no encontrada" });
    }

    const updateData = {};
    const body = req.body || {};

    for (const field of [
      "name",
      "description",
      "category",
      "yieldName",
      "yieldUnit",
    ]) {
      if (body[field] !== undefined)
        updateData[field] = String(body[field]).trim();
    }

    if (body.price !== undefined) {
      updateData.price = parseNonNegativeNumber(body.price, "El precio", {
        allowZero: false,
      });
    }
    if (body.discountRate !== undefined) {
      updateData.discountRate = parseNonNegativeNumber(
        body.discountRate,
        "El descuento",
      );
    }
    for (const field of ["ofer", "carousel", "outstanding"]) {
      if (body[field] !== undefined)
        updateData[field] = parseBoolean(body[field], field);
    }
    if (body.yieldQuantity !== undefined) {
      updateData.yieldQuantity = parseNonNegativeNumber(
        body.yieldQuantity,
        "El rendimiento",
        { allowZero: false },
      );
    }
    if (
      body.yieldUnit !== undefined &&
      !VALID_YIELD_UNITS.includes(updateData.yieldUnit)
    ) {
      return res.status(400).json({ error: "Unidad de rendimiento inválida" });
    }
    if (body.yieldUnit !== undefined && updateData.yieldUnit !== existingCake.yieldUnit) {
      const [hasBalance, hasMovement, hasAdjustment] = await Promise.all([
        StockBalance.exists({ itemType: "PRODUCT", product: existingCake._id }),
        StockMovement.exists({ itemType: "PRODUCT", product: existingCake._id }),
        StockAdjustment.exists({ itemType: "PRODUCT", product: existingCake._id }),
      ]);
      if (hasBalance || hasMovement || hasAdjustment) {
        return res.status(409).json({
          error: "No se puede cambiar la unidad de inventario de un producto con historial de stock. Se requiere una conversión explícita y auditada.",
        });
      }
    }
    if (body.ingredients !== undefined) {
      updateData.ingredients = normalizeRecipeIngredients(body.ingredients);

      const previousIngredientIds = new Set(
        existingCake.ingredients.map((item) => String(item.ingredient)),
      );
      const addedIngredientIds = [
        ...new Set(
          updateData.ingredients
            .map((item) => String(item.ingredient))
            .filter((id) => !previousIngredientIds.has(id)),
        ),
      ];

      if (addedIngredientIds.length) {
        const { Ingredient } = require("../models/ingredient");
        const activeCount = await Ingredient.countDocuments({
          _id: { $in: addedIngredientIds },
          isActive: { $ne: false },
        });
        if (activeCount !== addedIngredientIds.length) {
          return res.status(400).json({
            error:
              "No podés agregar ingredientes archivados o inexistentes a una receta.",
          });
        }
      }
    }

    if (req.file) {
      const uploadResult = await cloudinaryService.uploadImage(
        req.file.buffer,
        "breskitchen/cakes",
      );
      uploadedPublicId = uploadResult.public_id;
      updateData.image = uploadResult.secure_url;
      updateData.imagePublicId = uploadResult.public_id;
    }

    const updatedCake = await Cake.findByIdAndUpdate(cakeId, updateData, {
      new: true,
      runValidators: true,
    });

    if (!updatedCake) {
      return res.status(404).json({ error: "Receta no encontrada" });
    }

    if (req.file && existingCake.imagePublicId) {
      try {
        await cloudinaryService.deleteImage(existingCake.imagePublicId);
      } catch (deleteError) {
        console.error(
          "La receta se actualizó, pero no se pudo eliminar la imagen anterior:",
          deleteError,
        );
      }
    }

    uploadedPublicId = null;
    return res.json(updatedCake);
  } catch (error) {
    console.error("Error al actualizar la receta:", error);
    if (uploadedPublicId) {
      try {
        await cloudinaryService.deleteImage(uploadedPublicId);
      } catch (cleanupError) {
        console.error(
          "No se pudo limpiar la nueva imagen de Cloudinary:",
          cleanupError,
        );
      }
    }
    return res.status(error.statusCode || 500).json({
      error: error.statusCode ? error.message : "Error al actualizar la receta",
    });
  }
};

const getOne = async (req, res) => {
  const { id } = req.params;

  try {
    // Buscar la receta por ID en la base de datos
    const recipe = await Cake.findById(id)
      .populate({
        path: "ingredients.ingredient",
        select: "name unitPrice", // Incluir los campos 'name' y 'unitPrice' del ingrediente
      })
      .exec();

    if (!recipe) {
      return res.status(404).json({ error: "Receta no encontrada" });
    }

    res.json(recipe); // Devolver los detalles de la receta en formato JSON
  } catch (error) {
    console.error("Error al obtener los detalles de la receta", error);
    res
      .status(500)
      .json({ error: "Error al obtener los detalles de la receta" });
  }
};
const deleteOne = async (req, res) => {
  const cakeId = req.params.id;

  try {
    const existingCake = await Cake.findById(cakeId);
    if (!existingCake) {
      return res.status(404).json({ error: "Receta no encontrada" });
    }

    const [hasBalance, hasMovement, hasAdjustment, catalogProduct] = await Promise.all([
      StockBalance.exists({ itemType: "PRODUCT", product: existingCake._id }),
      StockMovement.exists({ itemType: "PRODUCT", product: existingCake._id }),
      StockAdjustment.exists({ itemType: "PRODUCT", product: existingCake._id }),
      Product.exists({ _id: existingCake._id }),
    ]);
    if (hasBalance || hasMovement || hasAdjustment || catalogProduct) {
      return res.status(409).json({
        error: "No se puede eliminar esta receta porque está vinculada al inventario o al catálogo. Conservá el registro histórico.",
      });
    }

    const deletedCake = await Cake.findByIdAndDelete(cakeId);
    if (!deletedCake) {
      return res.status(404).json({ error: "Receta no encontrada" });
    }

    if (deletedCake.imagePublicId) {
      try {
        await cloudinaryService.deleteImage(deletedCake.imagePublicId);
      } catch (cloudinaryError) {
        // La receta ya fue eliminada. No se revierte la respuesta por una falla externa;
        // el publicId queda disponible en logs para limpieza manual posterior.
        console.error(
          "Receta eliminada, pero falló la limpieza de Cloudinary:",
          {
            cakeId,
            publicId: deletedCake.imagePublicId,
            message: cloudinaryError.message,
          },
        );
      }
    }

    return res.json({ message: "Receta eliminada con éxito" });
  } catch (error) {
    console.error("Error al eliminar la receta", error);
    return res.status(500).json({ error: "Error al eliminar la receta" });
  }
};
const createOne = async (req, res) => {
  let uploadedPublicId = null;
  try {
    const cake = req.body;
    if (!req.file) {
      return res.status(400).json({ error: "La imagen es obligatoria" });
    }

    const recipeIngredients = normalizeRecipeIngredients(cake.ingredients);
    const ingredientIds = [
      ...new Set(recipeIngredients.map((item) => String(item.ingredient))),
    ];
    const activeIngredientsCount =
      await require("../models/ingredient").Ingredient.countDocuments({
        _id: { $in: ingredientIds },
        isActive: { $ne: false },
      });
    if (activeIngredientsCount !== ingredientIds.length) {
      return res.status(400).json({
        error:
          "La receta contiene ingredientes archivados o inexistentes. Reactivalos antes de crear la receta.",
      });
    }

    const yieldUnit = cake.yieldUnit ?? "unidad";
    if (!VALID_YIELD_UNITS.includes(yieldUnit)) {
      return res.status(400).json({ error: "Unidad de rendimiento inválida" });
    }

    const uploadResult = await cloudinaryService.uploadImage(
      req.file.buffer,
      "breskitchen/cakes",
    );
    uploadedPublicId = uploadResult.public_id;

    const createdCake = await Cake.create({
      name: cake.name,
      description: cake.description,
      price: parseNonNegativeNumber(cake.price, "El precio", {
        allowZero: false,
      }),
      discountRate:
        cake.discountRate === undefined ||
        cake.discountRate === null ||
        cake.discountRate === ""
          ? 0
          : parseNonNegativeNumber(cake.discountRate, "El descuento"),
      ofer: cake.ofer === undefined ? false : parseBoolean(cake.ofer, "ofer"),
      image: uploadResult.secure_url,
      imagePublicId: uploadResult.public_id,
      category: cake.category,
      carousel:
        cake.carousel === undefined
          ? false
          : parseBoolean(cake.carousel, "carousel"),
      outstanding:
        cake.outstanding === undefined
          ? false
          : parseBoolean(cake.outstanding, "outstanding"),
      ingredients: recipeIngredients,
      yieldQuantity:
        cake.yieldQuantity === undefined
          ? 1
          : parseNonNegativeNumber(cake.yieldQuantity, "El rendimiento", {
              allowZero: false,
            }),
      yieldUnit,
      yieldName: cake.yieldName ?? "",
    });

    uploadedPublicId = null;
    return res.status(201).json(createdCake);
  } catch (error) {
    console.error("Error al crear la receta:", error);
    if (uploadedPublicId) {
      try {
        await cloudinaryService.deleteImage(uploadedPublicId);
      } catch (cleanupError) {
        console.error(
          "No se pudo limpiar la imagen de la receta fallida:",
          cleanupError,
        );
      }
    }
    return res.status(error.statusCode || 500).json({
      error: error.statusCode ? error.message : "Error al crear la receta",
    });
  }
};

const updateOnePrice = async (req, res) => {
  const cakeId = req.params.id;
  const newPrice = req.body.price;

  try {
    const updatedCake = await Cake.findByIdAndUpdate(
      cakeId,
      {
        price: newPrice,
      },
      {
        new: true,
        runValidators: true,
      },
    );

    if (!updatedCake) {
      return res.status(404).json({
        error: "Receta no encontrada",
      });
    }

    res.json(updatedCake);
  } catch (error) {
    console.error("Error al actualizar el precio de la receta:", error);

    res.status(500).json({
      error: "Error al actualizar el precio de la receta",
    });
  }
};

module.exports = {
  getAll,
  getAllAdmin,
  getAllOfer,
  updateOne,
  updateOnePrice,
  getOne,
  deleteOne,
  createOne,
};
