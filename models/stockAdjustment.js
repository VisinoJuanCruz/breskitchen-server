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
      ref: "Product",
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
    lineKey: {
      type: String,
      required: true,
      trim: true,
      default: "stock-adjustment",
    },
  },
  { timestamps: true },
);

stockAdjustmentSchema.pre("validate", function () {
  if (!Number.isFinite(this.delta) || this.delta === 0) {
    this.invalidate(
      "delta",
      "delta debe ser un número finito distinto de cero",
    );
  }
  if (this.itemType === "INGREDIENT" && (!this.ingredient || this.product)) {
    this.invalidate(
      "ingredient",
      "El ajuste de ingrediente requiere solo ingredient",
    );
  }
  if (this.itemType === "PRODUCT" && (!this.product || this.ingredient)) {
    this.invalidate("product", "El ajuste de producto requiere solo product");
  }
});

stockAdjustmentSchema.index({ status: 1, createdAt: -1 });
stockAdjustmentSchema.index({ itemType: 1, ingredient: 1, createdAt: -1 });
stockAdjustmentSchema.index({ itemType: 1, product: 1, createdAt: -1 });

const adjustmentTransitions = {
  PENDING: ["CONFIRMING", "FAILED", "CANCELLED"],
  CONFIRMING: ["CONFIRMED", "FAILED"],
  CONFIRMED: [],
  FAILED: [],
  CANCELLED: [],
};

function validateAdjustmentUpdate(query) {
  const update = query.getUpdate() || {};

  // Campos permitidos según el operador de MongoDB.
  const allowedFields = {
    $set: new Set(["status", "confirmedAt", "updatedAt"]),
    $setOnInsert: new Set(["createdAt"]),
  };

  // Validar operadores y campos modificados.
  for (const [operator, values] of Object.entries(update)) {
    const allowed = allowedFields[operator];

    // No permitimos operadores desconocidos ni actualizaciones
    // de reemplazo que puedan modificar datos originales.
    if (!allowed) {
      throw new Error("Los datos originales del ajuste son inmutables");
    }

    if (!values || typeof values !== "object" || Array.isArray(values)) {
      throw new Error("Formato de actualización inválido");
    }

    for (const key of Object.keys(values)) {
      if (!allowed.has(key)) {
        throw new Error("Los datos originales del ajuste son inmutables");
      }
    }
  }

  // El estado actual debe estar incluido en el filtro para garantizar CAS.
  const currentStatus = query.getFilter()?.status;
  const nextStatus = update.$set?.status;

  if (typeof currentStatus !== "string") {
    throw new Error("Las transiciones de ajuste requieren CAS por estado");
  }

  // Permite actualizar confirmedAt sin cambiar el estado.
  if (!nextStatus || nextStatus === currentStatus) {
    return;
  }

  if (["CONFIRMED", "FAILED", "CANCELLED"].includes(currentStatus)) {
    throw new Error("Los ajustes en estados terminales son inmutables");
  }

  if (!adjustmentTransitions[currentStatus]?.includes(nextStatus)) {
    throw new Error(
      `Transición inválida de ajuste: ${currentStatus} -> ${nextStatus}`,
    );
  }
}

stockAdjustmentSchema.pre("save", async function () {
  if (this.isNew) return;
  const previous = await this.constructor
    .findById(this._id)
    .select(
      "operationId itemType ingredient product delta unit reason isInitial payloadHash createdBy lineKey status",
    )
    .lean();
  if (!previous) throw new Error("No se puede modificar un ajuste inexistente");
  const immutableFields = [
    "operationId",
    "itemType",
    "ingredient",
    "product",
    "delta",
    "unit",
    "reason",
    "isInitial",
    "payloadHash",
    "createdBy",
    "lineKey",
  ];
  for (const field of immutableFields) {
    if (String(this[field] ?? "") !== String(previous[field] ?? "")) {
      throw new Error("Los datos originales del ajuste son inmutables");
    }
  }
  if (
    this.status !== previous.status &&
    !adjustmentTransitions[previous.status]?.includes(this.status)
  ) {
    throw new Error(
      `Transición inválida de ajuste: ${previous.status} -> ${this.status}`,
    );
  }
  if (
    ["CONFIRMED", "FAILED", "CANCELLED"].includes(previous.status) &&
    this.isModified()
  ) {
    throw new Error("Los ajustes en estados terminales son inmutables");
  }
});

stockAdjustmentSchema.pre("findOneAndUpdate", function () {
  return validateAdjustmentUpdate(this);
});
stockAdjustmentSchema.pre("updateOne", function () {
  return validateAdjustmentUpdate(this);
});
stockAdjustmentSchema.pre("updateMany", function () {
  throw new Error("Los ajustes no permiten actualizaciones masivas");
});
stockAdjustmentSchema.pre("findOneAndDelete", function () {
  throw new Error(
    "Los ajustes históricos no se pueden eliminar desde la aplicación",
  );
});
stockAdjustmentSchema.pre("deleteOne", function () {
  throw new Error(
    "Los ajustes históricos no se pueden eliminar desde la aplicación",
  );
});
stockAdjustmentSchema.pre("deleteMany", function () {
  if (process.env.NODE_ENV !== "test") {
    throw new Error(
      "La eliminación masiva de ajustes solo está permitida en testing",
    );
  }
});
stockAdjustmentSchema.pre("replaceOne", function () {
  throw new Error("Los ajustes no permiten reemplazos");
});
stockAdjustmentSchema.pre("findOneAndReplace", function () {
  throw new Error("Los ajustes no permiten reemplazos");
});

stockAdjustmentSchema.index({ createdAt: -1 });

const StockAdjustment = mongoose.model(
  "StockAdjustment",
  stockAdjustmentSchema,
  "StockAdjustments",
);

module.exports = { StockAdjustment };
