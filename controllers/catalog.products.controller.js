const mongoose = require("mongoose");
const cloudinaryService = require("../services/cloudinary.service");
const { Category } = require("../models/category");
const { Product } = require("../models/product");
const { StockBalance } = require("../models/stockBalance");
const { StockMovement } = require("../models/stockMovement");
const { StockAdjustment } = require("../models/stockAdjustment");

const PUBLIC_PRODUCT_FIELDS = [
  "name",
  "description",
  "category",
  "price",
  "wholesalePrice",
  "discountRate",
  "ofer",
  "image",
  "imagePublicId",
  "carousel",
  "outstanding",
  "inventoryUnit",
  "minStock",
];
// Los datos de imagen solamente se modifican mediante archivos,
// nunca mediante URLs enviadas directamente desde el frontend.
const PRODUCT_WRITE_FIELDS = PUBLIC_PRODUCT_FIELDS.filter(
  (field) => !["image", "imagePublicId"].includes(field),
);
const CATEGORY_FIELDS = ["name", "description", "sortOrder"];

const parseBoolean = (value) => {
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  return null;
};

const getAllowedFields = (body, allowedFields) => {
  const result = {};

  for (const field of allowedFields) {
    if (body[field] !== undefined) {
      result[field] = body[field];
    }
  }

  return result;
};

const validateObjectId = (id) => mongoose.isValidObjectId(id);

const handleDuplicateKey = (error, res, message) => {
  if (error.code === 11000) {
    return res.status(409).json({ error: message });
  }

  return null;
};

// ======================================================
// CATEGORÍAS
// ======================================================

// GET /categories
const listCategories = async (req, res) => {
  try {
    const categories = await Category.find({ isActive: true })
      .sort({ sortOrder: 1, name: 1 })
      .lean();

    return res.json(categories);
  } catch (error) {
    console.error("listCategories:", error);

    return res.status(500).json({
      error: "No se pudieron obtener las categorías",
    });
  }
};

// GET /categories/admin/all
const listCategoriesAdmin = async (req, res) => {
  try {
    const categories = await Category.find({})
      .sort({ sortOrder: 1, name: 1 })
      .lean();

    return res.json(categories);
  } catch (error) {
    console.error("listCategoriesAdmin:", error);

    return res.status(500).json({
      error: "No se pudieron obtener las categorías",
    });
  }
};

// POST /categories
const createCategory = async (req, res) => {
  try {
    const name = String(req.body.name || "").trim();

    if (!name) {
      return res.status(400).json({
        error: "El nombre de la categoría es obligatorio",
      });
    }

    const category = await Category.create({
      name,
      description: req.body.description || "",
      sortOrder: req.body.sortOrder ?? 0,
    });

    return res.status(201).json(category);
  } catch (error) {
    const duplicate = handleDuplicateKey(
      error,
      res,
      "Ya existe una categoría con ese nombre",
    );

    if (duplicate) return duplicate;

    console.error("createCategory:", error);

    return res.status(400).json({
      error: error.message || "No se pudo crear la categoría",
    });
  }
};

// PUT /categories/:id
const updateCategory = async (req, res) => {
  if (!validateObjectId(req.params.id)) {
    return res.status(400).json({
      error: "ID de categoría inválido",
    });
  }

  try {
    const category = await Category.findById(req.params.id);

    if (!category) {
      return res.status(404).json({
        error: "Categoría no encontrada",
      });
    }

    const update = getAllowedFields(req.body, CATEGORY_FIELDS);

    if (update.name !== undefined) {
      update.name = String(update.name).trim();

      if (!update.name) {
        return res.status(400).json({
          error: "El nombre no puede estar vacío",
        });
      }

      category.name = update.name;
    }

    if (update.description !== undefined) {
      category.description = update.description;
    }

    if (update.sortOrder !== undefined) {
      category.sortOrder = update.sortOrder;
    }

    await category.save();

    return res.json(category);
  } catch (error) {
    const duplicate = handleDuplicateKey(
      error,
      res,
      "Ya existe una categoría con ese nombre",
    );

    if (duplicate) return duplicate;

    console.error("updateCategory:", error);

    return res.status(400).json({
      error: error.message || "No se pudo actualizar la categoría",
    });
  }
};

// PATCH /categories/:id/status
const updateCategoryStatus = async (req, res) => {
  if (!validateObjectId(req.params.id)) {
    return res.status(400).json({
      error: "ID de categoría inválido",
    });
  }

  const isActive = parseBoolean(req.body.isActive);

  if (isActive === null) {
    return res.status(400).json({
      error: "Debés indicar isActive como true o false",
    });
  }

  try {
    const category = await Category.findById(req.params.id);

    if (!category) {
      return res.status(404).json({
        error: "Categoría no encontrada",
      });
    }

    // No permitir archivar una categoría que todavía
    // tenga productos activos asociados.
    if (!isActive) {
      const activeProducts = await Product.countDocuments({
        category: category._id,
        isActive: true,
      });

      if (activeProducts > 0) {
        return res.status(409).json({
          error:
            "No se puede archivar esta categoría porque tiene productos activos asociados.",
          activeProducts,
        });
      }
    }

    category.isActive = isActive;
    await category.save();

    return res.json({
      message: isActive
        ? "Categoría activada correctamente"
        : "Categoría archivada correctamente",
      category,
    });
  } catch (error) {
    console.error("updateCategoryStatus:", error);

    return res.status(500).json({
      error: "No se pudo cambiar el estado de la categoría",
    });
  }
};

// ======================================================
// PRODUCTOS
// ======================================================

// GET /products
const listProducts = async (req, res) => {
  try {
    const filter = {
      isActive: true,
    };

    if (req.query.ofer === "true") {
      filter.ofer = true;
    }

    if (req.query.carousel === "true") {
      filter.carousel = true;
    }

    if (req.query.outstanding === "true") {
      filter.outstanding = true;
    }

    if (req.query.category) {
      if (!validateObjectId(req.query.category)) {
        return res.status(400).json({
          error: "ID de categoría inválido",
        });
      }

      filter.category = req.query.category;
    }

    if (req.query.search) {
      const search = String(req.query.search).trim();

      if (search) {
        filter.name = {
          $regex: search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
          $options: "i",
        };
      }
    }

    const products = await Product.find(filter)
      .select("name description category price discountRate ofer image carousel outstanding")
      .populate({
        path: "category",
        select: "name slug",
        match: { isActive: true },
      })
      .sort({ name: 1 })
      .lean();

    // Evita mostrar productos cuya categoría fue archivada.
    const visibleProducts = products.filter(
      (product) => product.category !== null,
    );

    return res.json(visibleProducts);
  } catch (error) {
    console.error("listProducts:", error);

    return res.status(500).json({
      error: "No se pudieron obtener los productos",
    });
  }
};

// GET /products/admin/all
const listProductsAdmin = async (req, res) => {
  try {
    const products = await Product.find({})
      .populate("category", "name slug isActive")
      .sort({ name: 1 })
      .lean();

    return res.json(products);
  } catch (error) {
    console.error("listProductsAdmin:", error);

    return res.status(500).json({
      error: "No se pudieron obtener los productos",
    });
  }
};

// GET /products/:id
const getProduct = async (req, res) => {
  if (!validateObjectId(req.params.id)) {
    return res.status(400).json({
      error: "ID de producto inválido",
    });
  }

  try {
    const product = await Product.findOne({
      _id: req.params.id,
      isActive: true,
    })
      .select("-wholesalePrice")
      .populate({
        path: "category",
        select: "name slug",
        match: { isActive: true },
      })
      .lean();

    if (!product || !product.category) {
      return res.status(404).json({
        error: "Producto no encontrado",
      });
    }

    return res.json(product);
  } catch (error) {
    console.error("getProduct:", error);

    return res.status(500).json({
      error: "No se pudo obtener el producto",
    });
  }
};

// POST /products

const createProduct = async (req, res) => {
  let uploadedPublicId = null;
  let productCreated = false;

  try {
    if (!req.file) {
      return res.status(400).json({
        error: "La imagen del producto es obligatoria",
      });
    }

    const data = getAllowedFields(req.body, PRODUCT_WRITE_FIELDS);

    data.name = String(data.name || "").trim();

    if (!data.name) {
      return res.status(400).json({
        error: "El nombre del producto es obligatorio",
      });
    }

    for (const field of ["price", "wholesalePrice", "minStock"]) {
      if (data[field] !== undefined) {
        data[field] = Number(data[field]);
        if (!Number.isFinite(data[field]) || data[field] < 0) {
          return res.status(400).json({ error: `El campo ${field} debe ser un número mayor o igual a cero` });
        }
      }
    }

    if (!validateObjectId(data.category)) {
      return res.status(400).json({
        error: "Seleccioná una categoría válida",
      });
    }

    const categoryExists = await Category.exists({
      _id: data.category,
      isActive: true,
    });

    if (!categoryExists) {
      return res.status(400).json({
        error: "La categoría no existe o está archivada",
      });
    }

    for (const field of ["ofer", "carousel", "outstanding"]) {
      if (data[field] !== undefined) {
        const parsed = parseBoolean(data[field]);

        if (parsed === null) {
          return res.status(400).json({
            error: `El campo ${field} debe ser booleano`,
          });
        }

        data[field] = parsed;
      }
    }

    if (data.inventoryUnit !== undefined && !["unidad", "porción", "kg", "g", "docena"].includes(data.inventoryUnit)) {
      return res.status(400).json({ error: "Unidad de inventario inválida" });
    }

    // Subir imagen a Cloudinary.
    const uploadResult = await cloudinaryService.uploadImage(
      req.file.buffer,
      "breskitchen/products",
    );

    uploadedPublicId = uploadResult.public_id;

    const product = await Product.create({
      ...data,
      image: uploadResult.secure_url,
      imagePublicId: uploadResult.public_id,
    });
    productCreated = true;
    await product.populate("category", "name slug");

    return res.status(201).json(product);
  } catch (error) {
    console.error("createProduct:", error);

    // Si falló la creación, no dejar imágenes huérfanas.
    if (uploadedPublicId && !productCreated)  {
      try {
        await cloudinaryService.deleteImage(uploadedPublicId);
      } catch (cleanupError) {
        console.error(
          "No se pudo limpiar la imagen de Cloudinary:",
          cleanupError,
        );
      }
    }

    return res.status(400).json({
      error: error.message || "No se pudo crear el producto",
    });
  }
};

// PUT /products/:id

const updateProduct = async (req, res) => {
  if (!validateObjectId(req.params.id)) {
    return res.status(400).json({
      error: "ID de producto inválido",
    });
  }

  let uploadedPublicId = null;
  let productSaved = false;

  try {
    const product = await Product.findById(req.params.id);

    if (!product) {
      return res.status(404).json({
        error: "Producto no encontrado",
      });
    }

    const update = getAllowedFields(req.body, PRODUCT_WRITE_FIELDS);

    if (update.name !== undefined) {
      update.name = String(update.name).trim();

      if (!update.name) {
        return res.status(400).json({
          error: "El nombre no puede estar vacío",
        });
      }
    }

    for (const field of ["price", "wholesalePrice", "minStock"]) {
      if (update[field] !== undefined) {
        update[field] = Number(update[field]);
        if (!Number.isFinite(update[field]) || update[field] < 0) {
          return res.status(400).json({ error: `El campo ${field} debe ser un número mayor o igual a cero` });
        }
      }
    }

    if (update.category !== undefined) {
      if (!validateObjectId(update.category)) {
        return res.status(400).json({
          error: "ID de categoría inválido",
        });
      }

      const categoryExists = await Category.exists({
        _id: update.category,
        isActive: true,
      });

      if (!categoryExists) {
        return res.status(400).json({
          error: "La categoría no existe o está archivada",
        });
      }
    }

    for (const field of ["ofer", "carousel", "outstanding"]) {
      if (update[field] !== undefined) {
        const parsed = parseBoolean(update[field]);

        if (parsed === null) {
          return res.status(400).json({
            error: `El campo ${field} debe ser booleano`,
          });
        }

        update[field] = parsed;
      }
    }

    if (update.inventoryUnit !== undefined) {
      if (!["unidad", "porción", "kg", "g", "docena"].includes(update.inventoryUnit)) {
        return res.status(400).json({ error: "Unidad de inventario inválida" });
      }
      if (update.inventoryUnit !== (product.inventoryUnit || "unidad")) {
        const legacyIds = [product._id, product.legacyCakeId].filter(Boolean);
        const [balanceExists, movementExists, adjustmentExists] = await Promise.all([
          StockBalance.exists({ itemType: "PRODUCT", product: { $in: legacyIds } }),
          StockMovement.exists({ itemType: "PRODUCT", product: { $in: legacyIds } }),
          StockAdjustment.exists({ itemType: "PRODUCT", product: { $in: legacyIds } }),
        ]);
        if (balanceExists || movementExists || adjustmentExists) {
          return res.status(409).json({
            error: "No se puede cambiar la unidad de inventario porque el producto ya tiene historial de stock.",
            code: "PRODUCT_INVENTORY_UNIT_LOCKED",
          });
        }
      }
    }

    // Guardamos la referencia anterior para eliminarla
    // únicamente después de guardar correctamente el producto.
    const previousImagePublicId = product.imagePublicId;

    Object.assign(product, update);

    // Si se seleccionó una imagen nueva, reemplazamos la anterior.
    if (req.file) {
      const uploadResult = await cloudinaryService.uploadImage(
        req.file.buffer,
        "breskitchen/products",
      );

      uploadedPublicId = uploadResult.public_id;

      product.image = uploadResult.secure_url;
      product.imagePublicId = uploadResult.public_id;
    }

    await product.save();
    productSaved = true;

    // La nueva imagen ya está guardada en MongoDB.
    // Ahora podemos eliminar la imagen anterior.
    if (
      req.file &&
      previousImagePublicId &&
      previousImagePublicId !== uploadedPublicId
    ) {
      try {
        await cloudinaryService.deleteImage(previousImagePublicId);
      } catch (deleteError) {
        console.error(
          "El producto se actualizó, pero no se pudo eliminar la imagen anterior:",
          deleteError,
        );
      }
    }

    await product.populate("category", "name slug");

    return res.json(product);
  } catch (error) {
    console.error("updateProduct:", error);

    // Si no se guardó el producto, eliminar la imagen nueva
    // que se haya subido durante esta operación.
    if (uploadedPublicId && !productSaved) {
      try {
        await cloudinaryService.deleteImage(uploadedPublicId);
      } catch (cleanupError) {
        console.error(
          "No se pudo limpiar la nueva imagen de Cloudinary:",
          cleanupError,
        );
      }
    }

    return res.status(400).json({
      error: error.message || "No se pudo actualizar el producto",
    });
  }
};

// PATCH /products/:id/status
const updateProductStatus = async (req, res) => {
  if (!validateObjectId(req.params.id)) {
    return res.status(400).json({
      error: "ID de producto inválido",
    });
  }

  const isActive = parseBoolean(req.body.isActive);

  if (isActive === null) {
    return res.status(400).json({
      error: "Debés indicar isActive como true o false",
    });
  }

  try {
    const product = await Product.findById(req.params.id);

    if (!product) {
      return res.status(404).json({
        error: "Producto no encontrado",
      });
    }

    if (isActive) {
      const categoryExists = await Category.exists({
        _id: product.category,
        isActive: true,
      });

      if (!categoryExists) {
        return res.status(400).json({
          error:
            "No se puede activar el producto porque su categoría está archivada",
        });
      }
    }

    product.isActive = isActive;
    await product.save();

    return res.json({
      message: isActive
        ? "Producto activado correctamente"
        : "Producto archivado correctamente",
      product,
    });
  } catch (error) {
    console.error("updateProductStatus:", error);

    return res.status(500).json({
      error: "No se pudo cambiar el estado del producto",
    });
  }
};


const updateProductMinStock = async (req, res) => {
  if (!validateObjectId(req.params.id)) return res.status(400).json({ error: "ID de producto inválido" });
  const minStock = Number(req.body.minStock);
  if (!Number.isFinite(minStock) || minStock < 0) {
    return res.status(400).json({ error: "El stock mínimo debe ser un número mayor o igual a cero" });
  }
  try {
    const product = await Product.findByIdAndUpdate(
      req.params.id, { $set: { minStock } }, { new: true, runValidators: true },
    );
    if (!product) return res.status(404).json({ error: "Producto no encontrado" });
    return res.json(product);
  } catch (error) {
    return res.status(400).json({ error: error.message || "No se pudo actualizar el stock mínimo" });
  }
};

module.exports = {
  listCategories,
  listCategoriesAdmin,
  createCategory,
  updateCategory,
  updateCategoryStatus,
  listProducts,
  listProductsAdmin,
  getProduct,
  createProduct,
  updateProduct,
  updateProductStatus,
  updateProductMinStock,
};
