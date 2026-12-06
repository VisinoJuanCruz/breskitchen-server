const express = require("express");

const {
    checkAuth,
    login,
    logout,
} = require("../controllers/auth.controller");

const router = express.Router();
const { loginValidators, handleValidationErrors } = require("../middleware/validators");
const authMiddleware = require("../middleware/auth");

router.get("/check-auth", authMiddleware, checkAuth);

router.post("/login", loginValidators, handleValidationErrors, login);

router.post("/logout", logout);

module.exports = router;
