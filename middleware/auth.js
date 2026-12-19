const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const { User } = require("../models/user");
const { getCachedAuthUser } = require("../utils/authUserCache");

const authMiddleware = async (req, res, next) => {
  const authToken = req.cookies?.authToken;
  if (!authToken) {
    return res.status(401).json({ success: false, error: "No token provided" });
  }

  let decodedToken;
  try {
    decodedToken = jwt.verify(authToken, process.env.JWT_SECRET);
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError || error instanceof jwt.TokenExpiredError || error instanceof jwt.NotBeforeError) {
      return res.status(401).json({ success: false, error: "Invalid token" });
    }
    console.error("Error verificando token:", error);
    return res.status(500).json({ success: false, error: "Error de autenticación" });
  }

  try {
    let user = null;
    if (decodedToken.sub && mongoose.isValidObjectId(decodedToken.sub)) {
      user = await getCachedAuthUser(decodedToken.sub, () =>
        User.findById(decodedToken.sub)
          .select("_id username role authVersion isActive")
          .lean(),
      );
    } else if (decodedToken.username) {
      // Compatibilidad temporal con sesiones emitidas antes de agregar roles.
      user = await User.findOne({ username: decodedToken.username })
        .select("_id username role authVersion isActive")
        .lean();
    }

    if (!user || user.isActive === false) {
      return res.status(401).json({ success: false, error: "Invalid or inactive user" });
    }

    const tokenAuthVersion = Number.isInteger(decodedToken.authVersion) ? decodedToken.authVersion : 0;
    const userAuthVersion = Number.isInteger(user.authVersion) ? user.authVersion : 0;
    if (tokenAuthVersion !== userAuthVersion) {
      return res.status(401).json({ success: false, error: "Session revoked" });
    }

    req.user = user;
    req.auth = decodedToken;
    return next();
  } catch (error) {
    console.error("Error consultando el usuario durante la autenticación:", error);
    return res.status(500).json({ success: false, error: "No se pudo validar la sesión" });
  }
};

module.exports = authMiddleware;
