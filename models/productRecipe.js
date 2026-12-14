const mongoose = require("mongoose");

const additionalIngredientSchema = new mongoose.Schema({
  ingredient: { type: mongoose.Schema.Types.ObjectId, ref: "Ingredient", required: true },
  quantity: { type: Number, required: true, min: 0.000001 },
  unit: { type: String, enum: ["g", "ml", "unidad"], required: true },
  stage: { type: String, default: "adicional", trim: true },
}, { _id: true });

const productRecipeSchema = new mongoose.Schema({
  product: { type: mongoose.Schema.Types.ObjectId, ref: "Product", required: true, unique: true, index: true },
  recipe: { type: mongoose.Schema.Types.ObjectId, ref: "Recipe", required: true, index: true },
  recipeConsumption: { type: Number, required: true, min: 0.000001 },
  recipeUnit: { type: String, enum: ["g", "ml", "unidad"], required: true },
  additionalIngredients: { type: [additionalIngredientSchema], default: [] },
  isActive: { type: Boolean, default: true, index: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
}, { timestamps: true });

productRecipeSchema.index({ product: 1 }, { unique: true });
module.exports = { ProductRecipe: mongoose.model("ProductRecipe", productRecipeSchema, "ProductRecipes") };
