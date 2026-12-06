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
    stock: { type: Number, default: 0 },
    minStock: { type: Number, default: 0 },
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

const Ingredient = mongoose.model("Ingredient", ingredientSchema, "Ingredients");

module.exports = { Ingredient };
