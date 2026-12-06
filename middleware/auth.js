const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");

const { User } = require("../models/user");

const authMiddleware = async (req, res, next) => {
    const authToken = req.cookies?.authToken;

    if (!authToken) {
        return res.status(401).json({
            success: false,
            error: "No token provided"
        });
    }

    try {
        const decodedToken = jwt.verify(
            authToken,
            process.env.JWT_SECRET
        );

        let user = null;

        if (decodedToken.sub && mongoose.isValidObjectId(decodedToken.sub)) {
            user = await User.findById(decodedToken.sub);
        } else if (decodedToken.username) {
            // Compatibilidad temporal con sesiones emitidas antes de agregar roles.
            user = await User.findOne({ username: decodedToken.username });
        }

        if (!user || user.isActive === false) {
            return res.status(401).json({
                success: false,
                error: "Invalid or inactive user"
            });
        }

        const tokenAuthVersion = Number.isInteger(decodedToken.authVersion)
            ? decodedToken.authVersion
            : 0;
        const userAuthVersion = Number.isInteger(user.authVersion)
            ? user.authVersion
            : 0;

        if (tokenAuthVersion !== userAuthVersion) {
            return res.status(401).json({
                success: false,
                error: "Session revoked"
            });
        }

        req.user = user;
        req.auth = decodedToken;

        return next();
    } catch (error) {
        return res.status(401).json({
            success: false,
            error: "Invalid token"
        });
    }
};

module.exports = authMiddleware;
