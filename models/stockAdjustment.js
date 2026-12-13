const mongoose = require("mongoose");

const stockAdjustmentSchema = new mongoose.Schema(
  {
    operationId: { type: String, required: true, unique: true, trim: true },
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
    delta: { type: Number, required: true },
    unit: {
      type: String,
      enum: ["kg", "g", "l", "ml", "unidad", "porción", "docena"],
      required: true,
    },
    reason: { type: String, required: true, trim: true },
    isInitial: { type: Boolean, default: false },
    payloadHash: { type: String, required: true },
    status: {
      type: String,
      enum: ["PENDING", "CONFIRMING", "CONFIRMED", "FAILED", "CANCELLED"],
      default: "PENDING",
      required: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    confirmedAt: { type: Date, default: null },
    lineKey: { type: String, required: true, trim: true, default: "stock-adjustment" },
  },
  { timestamps: true },
);

stockAdjustmentSchema.index({ status: 1, createdAt: -1 });
stockAdjustmentSchema.index({ itemType: 1, ingredient: 1, createdAt: -1 });
stockAdjustmentSchema.index({ itemType: 1, product: 1, createdAt: -1 });

const StockAdjustment = mongoose.model("StockAdjustment", stockAdjustmentSchema, "StockAdjustments");

module.exports = { StockAdjustment };
