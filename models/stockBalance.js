const mongoose = require("mongoose");

const stockBalanceSchema = new mongoose.Schema(
  {
    itemType: {
      type: String,
      enum: ["INGREDIENT", "PRODUCT"],
      required: true,
    },
    ingredient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Ingredient",
      default: null,
    },
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Cake",
      default: null,
    },
    quantity: { type: Number, default: 0, min: 0 },
    unit: {
      type: String,
      enum: ["kg", "g", "l", "ml", "unidad", "porción", "docena"],
      required: true,
    },
    version: { type: Number, default: 0, min: 0 },
    processingOperationId: { type: String, default: null },
    processingExpiresAt: { type: Date, default: null },
  },
  { timestamps: true },
);

stockBalanceSchema.index(
  { itemType: 1, ingredient: 1 },
  { unique: true, partialFilterExpression: { itemType: "INGREDIENT" } },
);
stockBalanceSchema.index(
  { itemType: 1, product: 1 },
  { unique: true, partialFilterExpression: { itemType: "PRODUCT" } },
);

const StockBalance = mongoose.model("StockBalance", stockBalanceSchema, "StockBalances");

module.exports = { StockBalance };
