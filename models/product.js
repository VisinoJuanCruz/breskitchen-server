const mongoose = require("mongoose");

const productSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 160 },
    description: { type: String, default: "", trim: true },
    category: { type: mongoose.Schema.Types.ObjectId, ref: "Category", required: true, index: true },
    price: { type: Number, required: true, min: 0, default: 0 },
    // Precio mayorista opcional. No se completa automáticamente en productos existentes.
    wholesalePrice: { type: Number, min: 0, default: undefined },
    discountRate: { type: Number, default: 0, min: 0, max: 100 },
    ofer: { type: Boolean, default: false },
    image: { type: String, default: "" },
    imagePublicId: { type: String, default: null },
    carousel: { type: Boolean, default: false },
    outstanding: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true, index: true },
    minStock: { type: Number, default: 0, min: 0 },
    // Unidad canónica para controlar el stock de productos terminados.
    inventoryUnit: { type: String, enum: ["unidad", "porción", "kg", "g", "docena"], default: "unidad", required: true },
    // Permite rastrear el Cake de origen durante la transición.
    legacyCakeId: { type: mongoose.Schema.Types.ObjectId, default: undefined, unique: true, sparse: true },
  },
  { timestamps: true },
);

productSchema.index({ name: 1 });
productSchema.index({ isActive: 1, name: 1 });
const Product = mongoose.model("Product", productSchema, "Products");
module.exports = { Product };
