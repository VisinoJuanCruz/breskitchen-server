const mongoose = require("mongoose");

const categorySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    normalizedName: { type: String, required: true, unique: true, index: true },
    slug: { type: String, required: true, unique: true, trim: true, lowercase: true },
    description: { type: String, default: "", trim: true, maxlength: 500 },
    isActive: { type: Boolean, default: true, index: true },
    sortOrder: { type: Number, default: 0 },
  },
  { timestamps: true },
);

categorySchema.pre("validate", function () {
  if (this.name) {
    this.name = this.name.trim();
    this.normalizedName = this.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    this.slug = this.normalizedName.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  }
});

const Category = mongoose.model("Category", categorySchema, "Categories");
module.exports = { Category };
