const mongoose = require("mongoose");

const recipeIngredientSchema = new mongoose.Schema(
  {
    ingredient: { type: mongoose.Schema.Types.ObjectId, ref: "Ingredient", required: true },
    quantity: { type: Number, required: true, min: 0 },
    quantityUnit: { type: String, enum: ["kg", "g", "l", "ml", "unidad"], default: undefined },
    stage: {
      type: String,
      enum: ["masa", "bizcochuelo", "relleno", "salsa", "cobertura", "decoracion", "terminacion", "otro", "default"],
      default: "default",
    },
  },
  { _id: true },
);

const recipeVersionSchema = new mongoose.Schema(
  {
    recipe: { type: mongoose.Schema.Types.ObjectId, ref: "Recipe", required: true, index: true },
    versionNumber: { type: Number, required: true, min: 1 },
    ingredients: { type: [recipeIngredientSchema], default: [] },
    changeNote: { type: String, default: "", trim: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true },
);

recipeVersionSchema.index({ recipe: 1, versionNumber: 1 }, { unique: true });
const RecipeVersion = mongoose.model("RecipeVersion", recipeVersionSchema, "RecipeVersions");
module.exports = { RecipeVersion };
