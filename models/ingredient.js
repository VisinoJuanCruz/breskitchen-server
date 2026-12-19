const mongoose = require("mongoose");
const Schema = mongoose.Schema;

const ingredientSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    unit: {
      type: String,
      enum: ["kg", "g", "l", "ml", "unidad"],
      default: "kg",
    },
    category: {
      type: String,
      enum: ["RAW_MATERIAL", "PACKAGING", "CLEANING", "OTHER"],
      default: "RAW_MATERIAL",
      index: true,
    },
    canBeUsedInRecipes: { type: Boolean, default: true, index: true },
    // Campo legado derivado de StockBalance. No editar ni usar para validar operaciones.
    stock: { type: Number, default: 0 },
    stockInitializationStatus: {
      type: String,
      enum: ["NOT_REQUIRED", "PENDING", "CONFIRMED", "FAILED"],
      default: "NOT_REQUIRED",
    },
    minStock: { type: Number, default: 0, min: 0 },
    unitPrice: { type: Number, default: 0 },
    defaultBrand: { type: String, default: "" },
    defaultSupplier: { type: String, default: "" },
    note: { type: String, default: "" },

    // Los documentos antiguos sin este campo se consideran activos.
    isActive: { type: Boolean, default: true, index: true },
    archivedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

ingredientSchema.index({ isActive: 1, name: 1 });
ingredientSchema.index({ isActive: 1, canBeUsedInRecipes: 1, name: 1 });

const Ingredient = mongoose.model("Ingredient", ingredientSchema, "Ingredients");

module.exports = { Ingredient };
