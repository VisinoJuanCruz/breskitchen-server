const express = require("express");
const authMiddleware = require("../middleware/auth");
const requireRole = require("../middleware/requireRole");
const controller = require("../controllers/production.controller");

const router = express.Router();
router.use(authMiddleware, requireRole("ADMIN"));
router.get("/configuration", controller.configuration);
router.put("/configuration", controller.saveConfiguration);
router.post("/preview", controller.preview);
router.post("/", controller.create);
router.get("/", controller.list);
module.exports = router;
