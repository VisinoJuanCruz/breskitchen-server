const mongoose = require("mongoose");

const customerProductPriceSchema = new mongoose.Schema(
  {
    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Customer",
      required: true,
      index: true,
    },
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
      index: true,
    },
    price: { type: Number, required: true, min: 0 },
    isActive: { type: Boolean, default: true },
    note: { type: String, default: "", trim: true, maxlength: 300 },
  },
  { timestamps: true },
);

// Se mantiene una sola configuración por cliente/producto.
// Al modificarla se actualiza el registro, evitando vigencias solapadas.
customerProductPriceSchema.index(
  { customer: 1, product: 1 },
  { unique: true },
);

const CustomerProductPrice = mongoose.model(
  "CustomerProductPrice",
  customerProductPriceSchema,
  "CustomerProductPrices",
);

module.exports = { CustomerProductPrice };
