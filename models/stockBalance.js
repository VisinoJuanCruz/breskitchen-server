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
      ref: "Product",
      default: null,
    },
    quantity: {
      type: Number,
      default: 0,
      validate: {
        validator: Number.isFinite,
        message: "quantity debe ser finito",
      },
    },
    unit: {
      type: String,
      enum: ["kg", "g", "l", "ml", "unidad", "porción", "docena"],
      required: true,
    },
    version: {
      type: Number,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: "version debe ser un entero",
      },
    },
    processingOperationId: { type: String, default: null },
    processingAttemptId: { type: String, default: null },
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

stockBalanceSchema.pre("validate", function () {
  if (this.itemType === "INGREDIENT" && !this.ingredient) {
    this.invalidate(
      "ingredient",
      "Un saldo de ingrediente requiere ingredient",
    );
  }
  if (this.itemType === "PRODUCT" && !this.product) {
    this.invalidate("product", "Un saldo de producto requiere product");
  }
  if (this.itemType === "INGREDIENT" && this.product) {
    this.invalidate(
      "product",
      "Un saldo de ingrediente no puede referenciar product",
    );
  }
  if (this.itemType === "PRODUCT" && this.ingredient) {
    this.invalidate(
      "ingredient",
      "Un saldo de producto no puede referenciar ingredient",
    );
  }
  if (this.processingOperationId && !this.processingAttemptId) {
    this.invalidate(
      "processingAttemptId",
      "Un lock requiere processingAttemptId",
    );
  }
});

function updateTouches(update, field) {
  if (!update || Array.isArray(update)) return true;
  if (Object.prototype.hasOwnProperty.call(update, field)) return true;
  return Object.values(update).some(
    (value) =>
      value &&
      typeof value === "object" &&
      Object.prototype.hasOwnProperty.call(value, field),
  );
}

function validateBalanceMutation(query) {
  const update = query.getUpdate();
  const changesQuantity = updateTouches(update, "quantity");
  const changesVersion = updateTouches(update, "version");
  const set = update?.$set || update || {};
  const filter = query.getFilter();
  const touchesLock = [
    "processingOperationId",
    "processingAttemptId",
    "processingExpiresAt",
  ].some((field) => updateTouches(update, field));
  if (
    touchesLock &&
    (!update?.$set ||
      ![
        "processingOperationId",
        "processingAttemptId",
        "processingExpiresAt",
      ].every((field) =>
        Object.prototype.hasOwnProperty.call(update.$set, field),
      ))
  ) {
    throw new Error("Los locks deben adquirirse o liberarse como un conjunto");
  }
  const isLockRefresh =
    Boolean(set.processingOperationId) &&
    filter.processingOperationId === set.processingOperationId &&
    Object.prototype.hasOwnProperty.call(filter, "processingAttemptId") &&
    Number.isInteger(filter.version);

  if (
    set.processingOperationId &&
    !isLockRefresh &&
    (!Number.isInteger(filter.version) || !Array.isArray(filter.$or))
  ) {
    throw new Error(
      "La adquisición de lock requiere CAS por versión y disponibilidad",
    );
  }

  if (set.processingOperationId === null) {
    if (
      !filter._id ||
      !filter.processingOperationId ||
      !Object.prototype.hasOwnProperty.call(filter, "processingAttemptId") ||
      set.processingAttemptId !== null
    ) {
      throw new Error(
        "La liberación del lock requiere verificar su propietario e intento",
      );
    }
  }
  if (!changesQuantity && !changesVersion) return;
  if (
    filter.processingOperationId &&
    !Object.prototype.hasOwnProperty.call(filter, "processingAttemptId")
  ) {
    throw new Error(
      "Las modificaciones bajo lock requieren processingAttemptId",
    );
  }
  if (
    !filter._id ||
    !Number.isInteger(filter.version) ||
    !Object.prototype.hasOwnProperty.call(filter, "processingOperationId")
  ) {
    throw new Error(
      "Las modificaciones de saldo requieren CAS por _id, version y lock",
    );
  }
  if (update?.$inc?.version !== 1) {
    throw new Error(
      "Cada modificación de saldo debe incrementar version exactamente en uno",
    );
  }
  const nextQuantity = update?.$set?.quantity ?? update.quantity;
  if (nextQuantity !== undefined && !Number.isFinite(Number(nextQuantity))) {
    throw new Error("La nueva cantidad de stock debe ser finita");
  }
}

stockBalanceSchema.pre("findOneAndUpdate", function () {
  return validateBalanceMutation(this);
});
stockBalanceSchema.pre("updateOne", function () {
  return validateBalanceMutation(this);
});
stockBalanceSchema.pre("updateMany", function () {
  throw new Error("Los saldos no permiten actualizaciones masivas");
});
stockBalanceSchema.pre("findOneAndDelete", function () {
  throw new Error("Los saldos no se pueden eliminar desde la aplicación");
});
stockBalanceSchema.pre("deleteOne", function () {
  throw new Error("Los saldos no se pueden eliminar desde la aplicación");
});
stockBalanceSchema.pre("deleteMany", function () {
  if (process.env.NODE_ENV !== "test") {
    throw new Error(
      "La eliminación masiva de saldos solo está permitida en testing",
    );
  }
});
stockBalanceSchema.pre("replaceOne", function () {
  throw new Error("Los saldos no permiten reemplazos");
});
stockBalanceSchema.pre("findOneAndReplace", function () {
  throw new Error("Los saldos no permiten reemplazos");
});
stockBalanceSchema.pre("save", function () {
  if (
    !this.isNew &&
    [
      "quantity",
      "version",
      "processingOperationId",
      "processingAttemptId",
      "processingExpiresAt",
    ].some((field) => this.isModified(field))
  ) {
    throw new Error(
      "Los saldos y locks solo se modifican mediante operaciones CAS del servicio de inventario",
    );
  }
});

stockBalanceSchema.index({ updatedAt: -1, _id: -1 });

const StockBalance = mongoose.model(
  "StockBalance",
  stockBalanceSchema,
  "StockBalances",
);

module.exports = { StockBalance };
