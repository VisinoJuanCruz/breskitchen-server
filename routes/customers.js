const express = require("express");
const authMiddleware = require("../middleware/auth");
const requireRole = require("../middleware/requireRole");
const controller = require("../controllers/customer.controller");

const router = express.Router();
const admin = [authMiddleware, requireRole("ADMIN")];

router.get("/", ...admin, controller.listCustomers);
router.get("/:id/prices", ...admin, controller.listCustomerPrices);
router.get("/:id/price/:productId", ...admin, controller.previewCustomerPrice);
router.put("/:id/prices/:productId", ...admin, controller.upsertCustomerPrice);
router.delete("/:id/prices/:productId", ...admin, controller.deleteCustomerPrice);
router.get("/:id", ...admin, controller.getCustomer);
router.post("/", ...admin, controller.createCustomer);
router.put("/:id", ...admin, controller.updateCustomer);

module.exports = router;
