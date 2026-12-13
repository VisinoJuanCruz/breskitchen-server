const mongoose = require("mongoose");
const VALID_UNITS = ["kg", "g", "l", "ml", "unidad"];

const { Ingredient } = require("../models/ingredient");
const { IngredientPriceHistory } = require("../models/ingredientPriceHistory");
const { Cake } = require("../models/cake");
const recipeImpactService = require("../services/recipeImpact.service");
const stockService = require("../services/stock.service");

const getAll = async (req, res) => {
  try {
    const includeArchived = req.query.includeArchived === "true";
    const filter = includeArchived ? {} : { isActive: { $ne: false } };
    const ingredients = await Ingredient.find(filter).sort({ name: 1 });
    res.status(200).json(ingredients);
  } catch (error) {
    console.error("Error al obtener ingredientes:", error);
    res.status(500).json({ error: "Error al obtener ingredientes" });
  }
};

const createOne = async (req, res) => {
  let createdIngredient;
  let initialStock = 0;

  try {
    const data = req.body;
    initialStock = Number(data.stock ?? 0);

    if (!Number.isFinite(initialStock) || initialStock < 0) {
      const error = new Error("El stock inicial debe ser un número positivo");
      error.statusCode = 400;
      throw error;
    }

    createdIngredient = await Ingredient.create({
      name: data.name,
      unit: data.unit ?? "kg",
      minStock: data.minStock ?? 0,
      unitPrice: data.unitPrice ?? 0,
      defaultBrand: data.defaultBrand ?? "",
      defaultSupplier: data.defaultSupplier ?? "",
      note: data.note ?? "",
      isActive: true,
      archivedAt: null,
      stockInitializationStatus: initialStock > 0 ? "PENDING" : "NOT_REQUIRED",
    });

    if (initialStock > 0) {
      const stockAdjustment = await stockService.createAdjustment({
        operationId: data.stockOperationId || `initial-ingredient-${createdIngredient._id}`,
        lineKey: `initial-ingredient-${createdIngredient._id}`,
        itemType: "INGREDIENT",
        itemId: createdIngredient._id,
        delta: initialStock,
        unit: createdIngredient.unit,
        reason: "Carga inicial de stock al crear el ingrediente",
        isInitial: true,
        createdBy: req.user._id,
      });

      createdIngredient.stockInitializationStatus = stockAdjustment.status;
      await createdIngredient.save();
    }

    res.status(201).json(createdIngredient);
  } catch (error) {
    console.error("Error al crear ingrediente:", error);
    res.status(error.statusCode || 500).json({
      error: error.statusCode ? error.message : "Error al crear ingrediente",
    });
  }
};

// Guarda los cambios del ingrediente y el historial de precio en una transacción.
const updateOne = async (req, res) => {
  const session = await mongoose.startSession();

  try {
    let updatedIngredient;

    await session.withTransaction(async () => {
      const ingredient = await Ingredient.findById(req.params.id).session(session);
      if (!ingredient) {
        const error = new Error("Ingrediente no encontrado");
        error.statusCode = 404;
        throw error;
      }

      const newUnit = req.body.unit ?? ingredient.unit;
      if (!VALID_UNITS.includes(newUnit)) {
        const error = new Error("Unidad de medida inválida");
        error.statusCode = 400;
        throw error;
      }

      if (newUnit !== ingredient.unit) {
        await Cake.updateMany(
          { "ingredients.ingredient": ingredient._id },
          { $set: { "ingredients.$[item].quantityUnit": newUnit } },
          {
            arrayFilters: [{ "item.ingredient": ingredient._id }],
            session,
          },
        );
      }

      const previousPrice = Number(ingredient.unitPrice ?? 0);
      const priceWasSent = req.body.unitPrice !== undefined;
      const newPrice = priceWasSent ? Number(req.body.unitPrice) : previousPrice;

      if (!Number.isFinite(newPrice) || newPrice < 0) {
        const error = new Error("El precio debe ser un número válido mayor o igual a cero");
        error.statusCode = 400;
        throw error;
      }

      if (priceWasSent && newPrice !== previousPrice) {
        await IngredientPriceHistory.create(
          [{
            ingredient: ingredient._id,
            previousPrice,
            newPrice,
            brand: req.body.defaultBrand ?? ingredient.defaultBrand ?? "",
            supplier: req.body.defaultSupplier ?? ingredient.defaultSupplier ?? "",
            note: req.body.priceNote ?? "Actualización desde edición del ingrediente",
          }],
          { session },
        );
      }

      if (req.body.name !== undefined) ingredient.name = req.body.name;
      if (req.body.unit !== undefined) ingredient.unit = newUnit;
      if (req.body.minStock !== undefined) ingredient.minStock = Number(req.body.minStock);
      if (priceWasSent) ingredient.unitPrice = newPrice;
      if (req.body.defaultBrand !== undefined) ingredient.defaultBrand = req.body.defaultBrand;
      if (req.body.defaultSupplier !== undefined) ingredient.defaultSupplier = req.body.defaultSupplier;
      if (req.body.note !== undefined) ingredient.note = req.body.note;

      await ingredient.save({ session });
      updatedIngredient = ingredient;
    });

    res.status(200).json(updatedIngredient);
  } catch (error) {
    console.error("Error actualizando ingrediente:", error);
    res.status(error.statusCode || 500).json({
      error: error.statusCode ? error.message : "Error actualizando ingrediente",
    });
  } finally {
    await session.endSession();
  }
};

const updateOnePrice = async (req, res) => {
  const session = await mongoose.startSession();

  try {
    let ingredient;
    let previousPrice;

    await session.withTransaction(async () => {
      ingredient = await Ingredient.findById(req.params.id).session(session);
      if (!ingredient) {
        const error = new Error("Ingrediente no encontrado");
        error.statusCode = 404;
        throw error;
      }

      previousPrice = Number(ingredient.unitPrice ?? 0);
      const newPrice = Number(req.body.unitPrice);

      if (!Number.isFinite(newPrice) || newPrice < 0) {
        const error = new Error("El precio debe ser un número válido mayor o igual a cero");
        error.statusCode = 400;
        throw error;
      }

      if (newPrice !== previousPrice) {
        await IngredientPriceHistory.create(
          [{
            ingredient: ingredient._id,
            previousPrice,
            newPrice,
            brand: req.body.brand ?? ingredient.defaultBrand ?? "",
            supplier: req.body.supplier ?? ingredient.defaultSupplier ?? "",
            note: req.body.note ?? "",
          }],
          { session },
        );
      }

      ingredient.unitPrice = newPrice;
      await ingredient.save({ session });
    });

    const affectedRecipes = previousPrice === ingredient.unitPrice
      ? []
      : await recipeImpactService.calculateImpact(
          ingredient._id,
          previousPrice,
          ingredient.unitPrice,
        );

    res.status(200).json({ ingredient, affectedRecipes });
  } catch (error) {
    console.error("Error al actualizar precio:", error);
    res.status(error.statusCode || 500).json({
      error: error.statusCode ? error.message : "Error al actualizar el precio del ingrediente",
    });
  } finally {
    await session.endSession();
  }
};

const updateOneName = async (req, res) => {
  try {
    const updatedIngredient = await Ingredient.findByIdAndUpdate(
      req.params.id,
      { name: req.body.name },
      { new: true, runValidators: true },
    );

    if (!updatedIngredient) {
      return res.status(404).json({ error: "Ingrediente no encontrado" });
    }

    res.json(updatedIngredient);
  } catch (error) {
    console.error("Error al actualizar el nombre:", error);
    res.status(500).json({ error: "Error al actualizar el nombre del ingrediente" });
  }
};

const archiveOne = async (req, res) => {
  try {
    const ingredient = await Ingredient.findByIdAndUpdate(
      req.params.id,
      { $set: { isActive: false, archivedAt: new Date() } },
      { new: true },
    );
    if (!ingredient) {
      return res.status(404).json({ error: "Ingrediente no encontrado" });
    }
    res.json({ message: "Ingrediente archivado", ingredient });
  } catch (error) {
    console.error("Error al archivar ingrediente:", error);
    res.status(500).json({ error: "Error al archivar el ingrediente" });
  }
};

const restoreOne = async (req, res) => {
  try {
    const ingredient = await Ingredient.findByIdAndUpdate(
      req.params.id,
      { $set: { isActive: true, archivedAt: null } },
      { new: true },
    );
    if (!ingredient) {
      return res.status(404).json({ error: "Ingrediente no encontrado" });
    }
    res.json({ message: "Ingrediente reactivado", ingredient });
  } catch (error) {
    console.error("Error al reactivar ingrediente:", error);
    res.status(500).json({ error: "Error al reactivar el ingrediente" });
  }
};

const getPriceHistory = async (req, res) => {
  try {
    const ingredient = await Ingredient.findById(req.params.id).select("_id");
    if (!ingredient) {
      return res.status(404).json({ error: "Ingrediente no encontrado" });
    }

    const history = await IngredientPriceHistory.find({
      ingredient: ingredient._id,
    }).sort({ createdAt: -1 });

    res.json(history);
  } catch (error) {
    console.error("Error al consultar historial de precios:", error);
    res.status(500).json({ error: "Error al consultar el historial de precios" });
  }
};

const deleteOne = async (req, res) => {
  try {
    const ingredient = await Ingredient.findById(req.params.id);
    if (!ingredient) {
      return res.status(404).json({ error: "Ingrediente no encontrado" });
    }

    const recipes = await Cake.find({
      "ingredients.ingredient": ingredient._id,
    }).select("_id name");

    if (recipes.length > 0) {
      return res.status(409).json({
        error: "No se puede eliminar este ingrediente porque está utilizado en recetas existentes. Archivá el ingrediente para dejar de utilizarlo.",
        recipes: recipes.map(({ _id, name }) => ({ id: _id, name })),
      });
    }

    const hasPriceHistory = await IngredientPriceHistory.exists({
      ingredient: ingredient._id,
    });

    if (hasPriceHistory) {
      return res.status(409).json({
        error: "Este ingrediente tiene historial de precios. Archivarlo conserva el registro histórico sin perder información.",
        recipes: [],
      });
    }

    await Ingredient.deleteOne({ _id: ingredient._id });
    res.json({ message: "Ingrediente eliminado con éxito" });
  } catch (error) {
    console.error("Error al eliminar ingrediente:", error);
    res.status(500).json({ error: "Error al eliminar el ingrediente" });
  }
};

module.exports = {
  getAll,
  createOne,
  updateOne,
  updateOnePrice,
  updateOneName,
  archiveOne,
  restoreOne,
  getPriceHistory,
  deleteOne,
};
