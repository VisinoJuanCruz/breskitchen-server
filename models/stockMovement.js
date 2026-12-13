const mongoose = require("mongoose");

const stockMovementSchema = new mongoose.Schema(
  {
    operationId: { type: String, required: true, trim: true },
    lineKey: { type: String, required: true, trim: true },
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
    quantityBefore: { type: Number, default: null },
    quantityAfter: { type: Number, default: null },
    balanceVersion: { type: Number, default: null },
    unit: {
      type: String,
      enum: ["kg", "g", "l", "ml", "unidad", "porción", "docena"],
      required: true,
    },
    movementType: {
      type: String,
      enum: [
        "INITIAL_ADJUSTMENT",
        "ADJUSTMENT",
        "PURCHASE",
        "PRODUCTION_IN",
        "PRODUCTION_OUT",
        "SALE_OUT",
        "WASTE",
        "REVERSAL",
      ],
      required: true,
    },
    referenceType: { type: String, required: true },
    referenceId: { type: mongoose.Schema.Types.ObjectId, required: true },
    reason: { type: String, required: true, trim: true },
    status: {
      type: String,
      enum: ["PENDING", "BALANCE_APPLIED", "CONFIRMED", "REVERSED", "FAILED"],
      default: "PENDING",
      required: true,
    },
    effectiveAt: { type: Date, default: Date.now },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    payloadHash: { type: String, required: true, trim: true },
  },
  { timestamps: true },
);

stockMovementSchema.index(
  { operationId: 1, lineKey: 1 },
  { unique: true },
);
stockMovementSchema.index({ itemType: 1, ingredient: 1, effectiveAt: -1 });
stockMovementSchema.index({ itemType: 1, product: 1, effectiveAt: -1 });
stockMovementSchema.index({ referenceType: 1, referenceId: 1 });

stockMovementSchema.pre("findOneAndUpdate", async function () {
  const movement = await this.model.findOne(this.getFilter()).select("status").lean();
  if (!movement) return;

  const update = this.getUpdate() || {};
  const nextStatus = update.$set?.status;

  if (movement.status === "CONFIRMED" || movement.status === "REVERSED") {
    throw new Error("Los movimientos confirmados o reversados son inmutables");
  }

  if (nextStatus) {
    const allowed = {
      PENDING: ["BALANCE_APPLIED", "FAILED", "REVERSED"],
      BALANCE_APPLIED: ["CONFIRMED", "FAILED", "REVERSED"],
      FAILED: [],
      CONFIRMED: [],
      REVERSED: [],
    };

    if (!allowed[movement.status]?.includes(nextStatus)) {
      throw new Error(`Transición inválida de movimiento: ${movement.status} -> ${nextStatus}`);
    }
  }
});
stockMovementSchema.pre("updateOne", async function () {
  const movement = await this.model.findOne(this.getFilter()).select("status").lean();
  if (!movement) return;

  const update = this.getUpdate() || {};
  const nextStatus = update.$set?.status;

  if (movement.status === "CONFIRMED" || movement.status === "REVERSED") {
    throw new Error("Los movimientos confirmados o reversados son inmutables");
  }

  if (nextStatus) {
    const allowed = {
      PENDING: ["BALANCE_APPLIED", "FAILED", "REVERSED"],
      BALANCE_APPLIED: ["CONFIRMED", "FAILED", "REVERSED"],
      FAILED: [],
      CONFIRMED: [],
      REVERSED: [],
    };
    if (!allowed[movement.status]?.includes(nextStatus)) {
      throw new Error(`Transición inválida de movimiento: ${movement.status} -> ${nextStatus}`);
    }
  }
});
stockMovementSchema.pre("updateMany", function () {
  throw new Error("Los movimientos no permiten actualizaciones masivas");
});
stockMovementSchema.pre("findByIdAndUpdate", function () {
  throw new Error("Usar transiciones de estado explícitas");
});
stockMovementSchema.pre("deleteOne", function () {
  throw new Error("Los movimientos no se pueden eliminar");
});
stockMovementSchema.pre("deleteMany", function () {
  throw new Error("Los movimientos no se pueden eliminar");
});

const StockMovement = mongoose.model("StockMovement", stockMovementSchema, "StockMovements");

module.exports = { StockMovement };
