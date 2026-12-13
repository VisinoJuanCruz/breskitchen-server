const mongoose = require("mongoose");

const quantityHistorySchema = new mongoose.Schema(
  {
    itemId: { type: mongoose.Schema.Types.ObjectId, required: true },
    productNameSnapshot: { type: String, required: true, trim: true },
    field: {
      type: String,
      enum: ["requestedQuantity", "plannedQuantity"],
      required: true,
    },
    previousValue: { type: Number, default: null, min: 0 },
    newValue: { type: Number, default: null, min: 0 },
    reason: { type: String, default: "", trim: true, maxlength: 300 },
    changedAt: { type: Date, default: Date.now, required: true },
    changedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
  },
  { _id: false },
);

const itemPriceHistorySchema = new mongoose.Schema(
  {
    previousPrice: { type: Number, required: true, min: 0 },
    newPrice: { type: Number, required: true, min: 0 },
    changedAt: { type: Date, default: Date.now, required: true },
    changedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    reason: { type: String, default: "", trim: true, maxlength: 300 },
  },
  { _id: false },
);

const removedItemHistorySchema = new mongoose.Schema(
  {
    itemId: { type: mongoose.Schema.Types.ObjectId, required: true },
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
    },
    productNameSnapshot: { type: String, required: true, trim: true },
    confirmationStatus: {
      type: String,
      enum: ["CONFIRMED", "ESTIMATED"],
      required: true,
    },
    requestedQuantity: { type: Number, default: null },
    plannedQuantity: { type: Number, default: null },
    unitPrice: { type: Number, required: true, min: 0 },
    priceSource: {
      type: String,
      enum: [
        "CUSTOMER_PRODUCT_PRICE",
        "BASE_PRICE",
        "CUSTOMER_ADJUSTMENT",
        "MANUAL",
      ],
      required: true,
    },
    subtotal: { type: Number, default: null },
    notes: { type: String, default: "" },
    priceHistory: { type: [itemPriceHistorySchema], default: [] },
    removedAt: { type: Date, default: Date.now, required: true },
    removedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    reason: { type: String, default: "", trim: true, maxlength: 300 },
  },
  { _id: false },
);

const customerOrderItemSchema = new mongoose.Schema(
  {
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
    },
    productNameSnapshot: {
      type: String,
      required: true,
      trim: true,
      maxlength: 160,
    },
    confirmationStatus: {
      type: String,
      enum: ["CONFIRMED", "ESTIMATED"],
      required: true,
      default: "CONFIRMED",
    },
    requestedQuantity: { type: Number, default: null, min: 0.000001 },
    plannedQuantity: { type: Number, default: null, min: 0.000001 },
    unitPrice: { type: Number, required: true, min: 0 },
    priceSource: {
      type: String,
      enum: [
        "CUSTOMER_PRODUCT_PRICE",
        "BASE_PRICE",
        "CUSTOMER_ADJUSTMENT",
        "MANUAL",
      ],
      required: true,
    },
    subtotal: { type: Number, default: null, min: 0 },
    notes: { type: String, default: "", trim: true, maxlength: 1000 },
    priceHistory: { type: [itemPriceHistorySchema], default: [] },
  },
  { timestamps: true },
);

const customerOrderSchema = new mongoose.Schema(
  {
    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Customer",
      required: true,
      index: true,
    },
    customerNameSnapshot: {
      type: String,
      required: true,
      trim: true,
      maxlength: 160,
    },
    orderDate: { type: Date, required: true, default: Date.now },
    deliveryDate: { type: Date, required: true, index: true },
    source: {
      type: String,
      enum: ["WHATSAPP", "IN_PERSON", "SYSTEM"],
      required: true,
      default: "WHATSAPP",
    },
    status: {
      type: String,
      enum: ["ACTIVE", "CANCELLED"],
      required: true,
      default: "ACTIVE",
      index: true,
    },
    items: {
      type: [customerOrderItemSchema],
      validate: {
        validator(items) {
          return Array.isArray(items) && items.length > 0;
        },
        message: "El encargo debe contener al menos un producto",
      },
    },
    notes: { type: String, default: "", trim: true, maxlength: 2000 },
    quantityHistory: { type: [quantityHistorySchema], default: [] },
    removedItemsHistory: {
      type: [removedItemHistorySchema],
      default: [],
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    cancelledAt: { type: Date, default: null },
    cancelledBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  { timestamps: true },
);

customerOrderSchema.index({ deliveryDate: 1, status: 1 });
customerOrderSchema.index({ customer: 1, orderDate: -1 });

const CustomerOrder = mongoose.model(
  "CustomerOrder",
  customerOrderSchema,
  "CustomerOrders",
);
module.exports = { CustomerOrder };
