const mongoose = require("mongoose");

const customerSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 160 },
    type: { type: String, enum: ["FINAL", "RESELLER"], required: true, default: "FINAL" },
    address: { type: String, default: "", trim: true, maxlength: 300 },
    whatsapp: { type: String, default: "", trim: true, maxlength: 40 },
    description: { type: String, default: "", trim: true, maxlength: 1000 },
    businessType: { type: String, default: "", trim: true, maxlength: 100 },
    isActive: { type: Boolean, default: true, index: true },
    deactivatedAt: { type: Date, default: null },
    pricing: {
      tier: { type: String, enum: ["RETAIL", "WHOLESALE"], default: "RETAIL" },
      adjustmentPercent: { type: Number, default: 0, min: -100, max: 500 },
    },
    commercialDefaults: {
      saleMode: { type: String, enum: ["DIRECT", "CONSIGNMENT"], default: "DIRECT" },
      paymentTerm: { type: String, enum: ["IMMEDIATE", "DEFERRED"], default: "IMMEDIATE" },
      deteriorationPolicy: {
        type: String,
        enum: ["REPLACEMENT", "CREDIT", "CUSTOM"],
        default: "REPLACEMENT",
      },
    },
    preferredDeliveryDays: {
      type: [{ type: Number, min: 0, max: 6 }],
      default: [],
    },
    trackHistory: { type: Boolean, default: true },
  },
  { timestamps: true },
);

customerSchema.index({ name: 1, isActive: 1 });

const Customer = mongoose.model("Customer", customerSchema, "Customers");
module.exports = { Customer };
