
const mongoose = require("mongoose");

const variantIngredientSchema = new mongoose.Schema(
  {
    ingredient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Ingredient",
      required: true,
    },
    quantity: {
      type: Number,
      required: true,
      min: 0,
    },
    quantityUnit: {
      type: String,
      enum: ["kg", "g", "l", "ml", "unidad"],
      default: undefined,
    },
    stage: {
      type: String,
      enum: [
        "masa",
        "bizcochuelo",
        "relleno",
        "salsa",
        "cobertura",
        "decoracion",
        "terminacion",
        "otro",
        "default",
      ],
      default: "default",
    },
  },
  { _id: true },
);

const recipeVariantSchema = new mongoose.Schema(
  {
    recipeVersion: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "RecipeVersion",
      required: true,
      index: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    description: {
      type: String,
      default: "",
      trim: true,
    },
    ingredients: {
      type: [variantIngredientSchema],
      default: [],
    },
    isDefault: {
      type: Boolean,
      default: false,
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
  },
  { timestamps: true },
);

// Evita nombres duplicados dentro de una misma versión.
recipeVariantSchema.index(
  { recipeVersion: 1, name: 1 },
  { unique: true },
);

// Una sola variante predeterminada por versión.
recipeVariantSchema.index(
  { recipeVersion: 1 },
  {
    unique: true,
    partialFilterExpression: { isDefault: true },
  },
);

const RecipeVariant = mongoose.model(
  "RecipeVariant",
  recipeVariantSchema,
  "RecipeVariants",
);

module.exports = { RecipeVariant };
