const mongoose = require("mongoose");

const recipeSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 160 },
    description: { type: String, default: "", trim: true },
    isActive: { type: Boolean, default: true, index: true },
    currentVersion: { type: Number, required: true, default: 1, min: 1 },
    // Referencia únicamente para trazabilidad de la migración desde Cakes.
    baseQuantity: { type: Number, min: 0.000001, default: null },
    baseUnit: {
      type: String,
      enum: ["g", "ml", "unidad", null],
      default: null,
    },
    legacyCakeId: {
      type: mongoose.Schema.Types.ObjectId,
      default: undefined,
      unique: true,
      sparse: true,
    },
  },
  { timestamps: true },
);

const Recipe = mongoose.model("Recipe", recipeSchema, "Recipes");
module.exports = { Recipe };
