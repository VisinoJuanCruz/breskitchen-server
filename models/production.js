const mongoose = require("mongoose");

const productionIngredientSchema = new mongoose.Schema({
  ingredient: { type: mongoose.Schema.Types.ObjectId, ref: "Ingredient", required: true },
  ingredientNameSnapshot: { type: String, required: true },
  plannedQuantity: { type: Number, required: true, min: 0 },
  actualQuantity: { type: Number, required: true, min: 0 },
  unit: { type: String, enum: ["g", "ml", "unidad"], required: true },
  action: { type: String, enum: ["ORIGINAL", "PARTIAL", "OMITTED", "SUBSTITUTED", "IGNORED_SHORTAGE", "SUBSTITUTE"], required: true },
  replacementFor: { type: mongoose.Schema.Types.ObjectId, ref: "Ingredient", default: null },
  note: { type: String, default: "" },
}, { _id: false });

const productionSchema = new mongoose.Schema({
  operationId: { type: String, required: true, unique: true, trim: true },
  status: { type: String, enum: ["CONFIRMED"], default: "CONFIRMED", required: true },
  products: [{
    product: { type: mongoose.Schema.Types.ObjectId, ref: "Product", required: true },
    productNameSnapshot: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1 },
    recipe: { type: mongoose.Schema.Types.ObjectId, ref: "Recipe", required: true },
    recipeNameSnapshot: { type: String, required: true },
    recipeVersion: { type: Number, required: true },
    recipeBaseQuantity: { type: Number, required: true },
    recipeBaseUnit: { type: String, enum: ["g", "ml", "unidad"], required: true },
    recipeConsumptionPerProduct: { type: Number, required: true },
  }],
  ingredients: { type: [productionIngredientSchema], default: [] },
  allowNegativeStock: { type: Boolean, default: false },
  notes: { type: String, default: "", trim: true, maxlength: 1000 },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  producedAt: { type: Date, default: Date.now, required: true },
}, { timestamps: true });

productionSchema.index({ producedAt: -1 });
module.exports = { Production: mongoose.model("Production", productionSchema, "Productions") };
