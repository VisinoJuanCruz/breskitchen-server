const { body, param, validationResult } = require("express-validator");

/**
 * Función middleware para manejar errores de validación
 */
const handleValidationErrors = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ errors: errors.array() });
  }
  next();
};

/**
 * Validadores para autenticación
 */
const loginValidators = [
  // Validación conservadora para no invalidar usuarios ya existentes.
  body("username")
    .isString()
    .trim()
    .isLength({ min: 1, max: 100 })
    .withMessage("El usuario es obligatorio y no puede superar los 100 caracteres"),
  body("password")
    .isString()
    .isLength({ min: 1, max: 1024 })
    .withMessage("La contraseña es obligatoria"),
];

/**
 * Validadores para Ingredientes
 */
const createIngredientValidators = [
  body("name")
    .trim()
    .isLength({ min: 2, max: 100 })
    .withMessage("Ingredient name must be between 2 and 100 characters")
    .matches(/^[a-zA-Z\s\-áéíóúÁÉÍÓÚ]+$/)
    .withMessage(
      "Ingredient name can only contain letters, spaces, and hyphens",
    ),
  body("quantity")
    .optional()
    .isFloat({ min: 0 })
    .withMessage("Quantity must be a positive number"),
  body("unitPrice")
    .optional()
    .isFloat({ min: 0 })
    .withMessage("Unit price must be a positive number"),
  body("stock")
    .optional()
    .isFloat({ min: 0 })
    .withMessage("El stock inicial no puede ser negativo"),
  body("stockOperationId")
    .optional()
    .isString()
    .trim()
    .isLength({ min: 1, max: 100 })
    .withMessage("stockOperationId inválido"),
];

const updateIngredientPriceValidators = [
  param("id").isMongoId().withMessage("Invalid ingredient ID"),
  body("unitPrice")
    .isFloat({ min: 0 })
    .withMessage("Unit price must be a positive number"),
];

const updateIngredientNameValidators = [
  param("id").isMongoId().withMessage("Invalid ingredient ID"),
  body("name")
    .trim()
    .isLength({ min: 2, max: 100 })
    .withMessage("Ingredient name must be between 2 and 100 characters")
    .matches(/^[a-zA-Z\s\-áéíóúÁÉÍÓÚ]+$/)
    .withMessage(
      "Ingredient name can only contain letters, spaces, and hyphens",
    ),
];

const deleteIngredientValidators = [
  param("id").isMongoId().withMessage("Invalid ingredient ID"),
];

/**
 * Validadores para Cakes (Recetas)
 */
const createCakeValidators = [
  body("name")
    .trim()
    .isLength({ min: 2, max: 100 })
    .withMessage("Cake name must be between 2 and 100 characters"),

  body("description")
    .trim()
    .isLength({ min: 10, max: 500 })
    .withMessage("Description must be between 10 and 500 characters"),

  body("price")
    .isFloat({ min: 0.01 })
    .withMessage("Price must be greater than 0"),

  body("ofer").isBoolean().withMessage("ofer must be a boolean"),

  body("carousel").isBoolean().withMessage("carousel must be a boolean"),

  body("outstanding").isBoolean().withMessage("outstanding must be a boolean"),

  body("category")
    .trim()
    .isLength({ min: 2, max: 50 })
    .withMessage("Category must be between 2 and 50 characters"),

  body("ingredients")
    .isArray({ min: 1 })
    .withMessage("At least one ingredient is required")
    .custom((ingredients) => {
      const validStages = [
        "masa",
        "bizcochuelo",
        "relleno",
        "salsa",
        "cobertura",
        "decoracion",
        "terminacion",
        "otro",
      ];

      ingredients.forEach((ing) => {
        if (
          !ing.ingredient ||
          typeof ing.quantity !== "number" ||
          ing.quantity <= 0
        ) {
          throw new Error(
            "Each ingredient must have a valid ID and positive quantity",
          );
        }

        if (ing.stage && !validStages.includes(ing.stage)) {
          throw new Error(
            `Invalid stage '${ing.stage}'. Must be one of: ${validStages.join(", ")}`,
          );
        }
      });

      return true;
    }),
];

const updateCakeValidators = [
  param("id").isMongoId().withMessage("Invalid cake ID"),
  body("name")
    .optional()
    .trim()
    .isLength({ min: 2, max: 100 })
    .withMessage("Cake name must be between 2 and 100 characters"),
  body("description")
    .optional()
    .trim()
    .isLength({ min: 10, max: 500 })
    .withMessage("Description must be between 10 and 500 characters"),
  body("price")
    .optional()
    .isFloat({ min: 0.01 })
    .withMessage("Price must be greater than 0"),
  body("category")
    .optional()
    .trim()
    .isLength({ min: 2, max: 50 })
    .withMessage("Category must be between 2 and 50 characters"),
];

const updateCakePriceValidators = [
  param("id").isMongoId().withMessage("Invalid cake ID"),
  body("price")
    .isFloat({ min: 0.01 })
    .withMessage("Price must be greater than 0"),
];

const getCakeByIdValidators = [
  param("id").isMongoId().withMessage("Invalid cake ID"),
];

const deleteCakeValidators = [
  param("id").isMongoId().withMessage("Invalid cake ID"),
];

/**
 * Validadores para ajustes, recuperación e consulta de stock.
 */
const stockAdjustValidators = [
  body("operationId")
    .isString()
    .trim()
    .isLength({ min: 1, max: 100 })
    .withMessage("operationId es obligatorio"),
  body("lineKey")
    .isString()
    .trim()
    .isLength({ min: 1, max: 100 }),
  body("itemType")
    .isIn(["INGREDIENT", "PRODUCT"])
    .withMessage("itemType debe ser INGREDIENT o PRODUCT"),
  body("ingredientId")
    .if(body("itemType").equals("INGREDIENT"))
    .isMongoId()
    .withMessage("ingredientId debe ser un ObjectId válido"),
  body("productId")
    .if(body("itemType").equals("PRODUCT"))
    .isMongoId()
    .withMessage("productId debe ser un ObjectId válido"),
  body("delta")
    .toFloat()
    .custom((value) => Number.isFinite(value) && value !== 0)
    .withMessage("delta debe ser un número distinto de cero"),
  body("unit")
    .isIn(["kg", "g", "l", "ml", "unidad", "porción", "docena"])
    .withMessage("Unidad inválida"),
  body("reason")
    .isString()
    .trim()
    .isLength({ min: 3, max: 300 })
    .withMessage("reason debe indicar un motivo válido"),
  body("isInitial")
    .optional()
    .isBoolean()
    .withMessage("isInitial debe ser booleano"),
];

const getStockBalanceValidators = [
  param("itemType").isIn(["INGREDIENT", "PRODUCT"]),
  param("itemId").isMongoId(),
];

const recoverStockAdjustmentValidators = [
  param("operationId")
    .isString()
    .trim()
    .isLength({ min: 1, max: 100 }),
];

module.exports = {
  handleValidationErrors,
  loginValidators,
  createIngredientValidators,
  updateIngredientPriceValidators,
  updateIngredientNameValidators,
  deleteIngredientValidators,
  createCakeValidators,
  updateCakeValidators,
  updateCakePriceValidators,
  getCakeByIdValidators,
  deleteCakeValidators,
  stockAdjustValidators,
  getStockBalanceValidators,
  recoverStockAdjustmentValidators,
};
