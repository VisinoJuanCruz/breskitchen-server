const { Customer } = require("../models/customer");
const { CustomerProductPrice } = require("../models/customerProductPrice");
const { Product } = require("../models/product");

/**
 * Resuelve el precio vigente según esta prioridad:
 * 1. Precio fijo especial del cliente para el producto.
 * 2. Precio base de la lista asignada + ajuste porcentual del cliente.
 *
 * Un cliente mayorista nunca cae silenciosamente al precio minorista.
 */
async function resolveCustomerProductPrice(customerId, productId) {
  const [customer, product] = await Promise.all([
    Customer.findOne({ _id: customerId, isActive: true }).lean(),
    Product.findOne({ _id: productId, isActive: true }).lean(),
  ]);

  if (!customer) {
    const error = new Error("Cliente activo no encontrado");
    error.statusCode = 404;
    throw error;
  }

  if (!product) {
    const error = new Error("Producto activo no encontrado");
    error.statusCode = 404;
    throw error;
  }

  const special = await CustomerProductPrice.findOne({
    customer: customer._id,
    product: product._id,
    isActive: true,
  }).lean();

  if (special) {
    return {
      customerId: String(customer._id),
      productId: String(product._id),
      productName: product.name,
      tier: customer.pricing?.tier || "RETAIL",
      source: "CUSTOMER_PRODUCT_PRICE",
      basePrice: null,
      adjustmentPercent: 0,
      specialPrice: special.price,
      finalPrice: special.price,
    };
  }

  const tier = customer.pricing?.tier || "RETAIL";
  const basePrice = tier === "WHOLESALE" ? product.wholesalePrice : product.price;

  if (tier === "WHOLESALE" && (basePrice === undefined || basePrice === null)) {
    const error = new Error(
      `El producto "${product.name}" no tiene un precio mayorista configurado`,
    );
    error.statusCode = 409;
    throw error;
  }

  const adjustmentPercent = Number(customer.pricing?.adjustmentPercent || 0);
  const finalPrice = Math.round((Number(basePrice) * (1 + adjustmentPercent / 100) + Number.EPSILON) * 100) / 100;

  return {
    customerId: String(customer._id),
    productId: String(product._id),
    productName: product.name,
    tier,
    source: adjustmentPercent === 0 ? "BASE_PRICE" : "CUSTOMER_ADJUSTMENT",
    basePrice: Number(basePrice),
    adjustmentPercent,
    specialPrice: null,
    finalPrice,
  };
}

module.exports = { resolveCustomerProductPrice };
