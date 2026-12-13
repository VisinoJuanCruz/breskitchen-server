
const mongoose = require("mongoose");

const recipeOutputSchema = new mongoose.Schema(
  {
    // Nueva relación: cada rendimiento pertenece a una variante.
    recipeVariant: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "RecipeVariant",
      required: true,
      index: true,
    },

    // Campo legado: se conserva únicamente para facilitar la migración.
    // Se eliminará cuando todas las salidas estén migradas.
    recipeVersion: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "RecipeVersion",
      default: undefined,
    },

    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
      index: true,
    },
    quantity: {
      type: Number,
      required: true,
      min: 0.000001,
    },
    unit: {
      type: String,
      enum: ["unidad", "porción", "kg", "g", "docena"],
      required: true,
    },
    name: {
      type: String,
      default: "",
      trim: true,
    },
  },
  { timestamps: true },
);

// Un producto no puede repetirse dentro de la misma variante.
recipeOutputSchema.index(
  { recipeVariant: 1, product: 1 },
  { unique: true },
);

const RecipeOutput = mongoose.model(
  "RecipeOutput",
  recipeOutputSchema,
  "RecipeOutputs",
);

module.exports = { RecipeOutput };
