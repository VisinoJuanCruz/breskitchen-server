
const express = require("express");

const {
    checkAuth,
    login,
    logout,
} = require("../controllers/auth.controller");

const router = express.Router();
const { loginValidators, handleValidationErrors } = require("../middleware/validators");

router.get("/check-auth", checkAuth);

router.post("/login", loginValidators, handleValidationErrors, login);

router.post("/logout", logout);

module.exports = router;
