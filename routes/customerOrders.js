const express = require("express");
const authMiddleware = require("../middleware/auth");
const requireRole = require("../middleware/requireRole");
const controller = require("../controllers/customerOrder.controller");

const router = express.Router();
const admin = [authMiddleware, requireRole("ADMIN")];

router.get("/", ...admin, controller.listCustomerOrders);
router.get("/:id", ...admin, controller.getCustomerOrder);
router.post("/", ...admin, controller.createCustomerOrder);
router.put("/:id", ...admin, controller.updateCustomerOrder);
router.patch("/:id/items/:itemId/price", ...admin, controller.updateCustomerOrderItemPrice);
router.patch("/:id/cancel", ...admin, controller.cancelCustomerOrder);
router.delete("/:id/items/:itemId", ...admin, controller.removeCustomerOrderItem);

module.exports = router;
