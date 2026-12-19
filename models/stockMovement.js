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
      ref: "Product",
      default: null,
    },
    delta: {
      type: Number,
      required: true,
      validate: {
        validator: Number.isFinite,
        message: "delta debe ser finito",
      },
    },
    quantityBefore: {
      type: Number,
      required: true,
      validate: {
        validator: Number.isFinite,
        message: "quantityBefore debe ser finito",
      },
    },
    quantityAfter: {
      type: Number,
      required: true,
      validate: {
        validator: Number.isFinite,
        message: "quantityAfter debe ser finito",
      },
    },
    balanceVersion: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: "balanceVersion debe ser un entero",
      },
    },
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

stockMovementSchema.pre("validate", function () {
  if (this.isNew && this.status !== "PENDING") {
    this.invalidate("status", "Todo movimiento nuevo debe iniciar en PENDING");
  }
  if (this.itemType === "INGREDIENT" && (!this.ingredient || this.product)) {
    this.invalidate(
      "ingredient",
      "El movimiento de ingrediente requiere solo ingredient",
    );
  }
  if (this.itemType === "PRODUCT" && (!this.product || this.ingredient)) {
    this.invalidate(
      "product",
      "El movimiento de producto requiere solo product",
    );
  }
  if (
    Number.isFinite(this.quantityBefore) &&
    Number.isFinite(this.delta) &&
    Number.isFinite(this.quantityAfter) &&
    Math.abs(
      Number((this.quantityBefore + this.delta).toFixed(6)) -
        this.quantityAfter,
    ) > 1e-8
  ) {
    this.invalidate(
      "quantityAfter",
      "quantityAfter debe coincidir con quantityBefore + delta",
    );
  }
});

stockMovementSchema.index({ operationId: 1, lineKey: 1 }, { unique: true });
stockMovementSchema.index({ itemType: 1, ingredient: 1, effectiveAt: -1 });
stockMovementSchema.index({ itemType: 1, product: 1, effectiveAt: -1 });
stockMovementSchema.index({ referenceType: 1, referenceId: 1 });

const allowedTransitions = {
  PENDING: ["BALANCE_APPLIED", "FAILED", "REVERSED"],
  BALANCE_APPLIED: ["CONFIRMED", "FAILED", "REVERSED"],
  FAILED: [],
  CONFIRMED: [],
  REVERSED: [],
};

function validateMovementUpdate(query) {
  const update = query.getUpdate();

  if (!update || Array.isArray(update)) {
    throw new Error("Actualización de movimiento inválida");
  }

  const allowedFields = ["status", "updatedAt", "createdAt"];
  const changedKeys = [];

  for (const [operator, values] of Object.entries(update)) {
    if (operator.startsWith("$")) {
      if (!values || typeof values !== "object" || Array.isArray(values)) {
        throw new Error("Actualización de movimiento inválida");
      }

      // createdAt solamente se permite en $setOnInsert.
      const allowedForOperator =
        operator === "$setOnInsert"
          ? ["createdAt"]
          : operator === "$set"
            ? ["status", "updatedAt"]
            : [];

      const invalidKeys = Object.keys(values).filter(
        (key) => !allowedForOperator.includes(key),
      );

      if (invalidKeys.length > 0) {
        throw new Error(
          `Los datos históricos del movimiento son inmutables: ${invalidKeys.join(", ")}`,
        );
      }

      changedKeys.push(...Object.keys(values));
    } else {
      changedKeys.push(operator);
    }
  }

  if (changedKeys.some((key) => !allowedFields.includes(key))) {
    throw new Error("Los datos históricos del movimiento son inmutables");
  }

  const currentStatus = query.getFilter().status;
  const nextStatus = update.$set?.status ?? update.status;

  if (!nextStatus || nextStatus === currentStatus) return;

  if (typeof currentStatus !== "string") {
    throw new Error("Las transiciones de movimiento requieren CAS por estado");
  }

  if (["CONFIRMED", "REVERSED", "FAILED"].includes(currentStatus)) {
    throw new Error("Los movimientos en estados terminales son inmutables");
  }

  if (!allowedTransitions[currentStatus]?.includes(nextStatus)) {
    throw new Error(
      `Transición inválida de movimiento: ${currentStatus} -> ${nextStatus}`,
    );
  }
}

stockMovementSchema.pre("findOneAndUpdate", function () {
  return validateMovementUpdate(this);
});
stockMovementSchema.pre("updateOne", function () {
  return validateMovementUpdate(this);
});
stockMovementSchema.pre("updateMany", function () {
  throw new Error("Los movimientos no permiten actualizaciones masivas");
});
stockMovementSchema.pre("replaceOne", function () {
  throw new Error("Los movimientos no permiten reemplazos");
});
stockMovementSchema.pre("findOneAndReplace", function () {
  throw new Error("Los movimientos no permiten reemplazos");
});
stockMovementSchema.pre("findOneAndDelete", function () {
  throw new Error("Los movimientos no se pueden eliminar");
});
stockMovementSchema.pre("deleteOne", function () {
  throw new Error("Los movimientos no se pueden eliminar");
});
stockMovementSchema.pre("deleteMany", function () {
  throw new Error("Los movimientos no se pueden eliminar");
});

stockMovementSchema.pre("save", async function () {
  if (this.isNew) return;
  const previous = await this.constructor
    .findById(this._id)
    .select(
      "status operationId lineKey itemType ingredient product delta quantityBefore quantityAfter balanceVersion unit movementType referenceType referenceId reason createdBy payloadHash",
    )
    .lean();
  if (!previous)
    throw new Error("No se puede modificar un movimiento inexistente");

  const immutableFields = [
    "operationId",
    "lineKey",
    "itemType",
    "ingredient",
    "product",
    "delta",
    "quantityBefore",
    "quantityAfter",
    "balanceVersion",
    "unit",
    "movementType",
    "referenceType",
    "referenceId",
    "reason",
    "createdBy",
    "payloadHash",
  ];
  for (const field of immutableFields) {
    if (String(this[field] ?? "") !== String(previous[field] ?? "")) {
      throw new Error("Los datos históricos del movimiento son inmutables");
    }
  }
  if (
    this.status !== previous.status &&
    !allowedTransitions[previous.status]?.includes(this.status)
  ) {
    throw new Error(
      `Transición inválida de movimiento: ${previous.status} -> ${this.status}`,
    );
  }
  if (
    ["CONFIRMED", "REVERSED", "FAILED"].includes(previous.status) &&
    this.isModified()
  ) {
    throw new Error("Los movimientos terminales son inmutables");
  }
});

stockMovementSchema.index({ effectiveAt: -1, createdAt: -1 });

const StockMovement = mongoose.model(
  "StockMovement",
  stockMovementSchema,
  "StockMovements",
);

module.exports = { StockMovement };
