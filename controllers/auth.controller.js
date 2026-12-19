const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");

const { User } = require("../models/user");
const { invalidateAuthUser } = require("../utils/authUserCache");

const JWT_SECRET = process.env.JWT_SECRET;

const checkAuth = (req, res) => {
    return res.json({
        success: true,
        username: req.user.username,
        role: req.user.role,
    });
};

const login = async (req, res) => {
    const { username, password } = req.body;

    try {
        const user = await User.findOne({ username }).select("+password");

        if (!user || user.isActive === false) {
            return res.status(401).json({
                success: false,
                error: "Usuario o contraseña incorrectos",
            });
        }

        const passwordMatch = await bcrypt.compare(
            password,
            user.password
        );

        if (!passwordMatch) {
            return res.status(401).json({
                success: false,
                error: "Usuario o contraseña incorrectos",
            });
        }

        const role = user.role || "USER";
        const authVersion = Number.isInteger(user.authVersion) ? user.authVersion : 0;

        const token = jwt.sign(
            {
                sub: user._id.toString(),
                username: user.username,
                role,
                authVersion,
            },
            JWT_SECRET,
            { expiresIn: "1d" }
        );

        res.cookie("authToken", token, {
            httpOnly: true,
            sameSite: "None",
            secure: true,
            maxAge: 24 * 60 * 60 * 1000,
            path: "/",
        });

        return res.json({ success: true, role, username: user.username });

    } catch (error) {
        console.error("Error de autenticación:", error);

        return res.status(500).json({
            success: false,
            error: "Error de autenticación",
        });
    }
};

const logout = async (req, res) => {
    const authToken = req.cookies?.authToken;

    if (authToken) {
        try {
            const decodedToken = jwt.verify(authToken, JWT_SECRET);

            let user = null;

            if (decodedToken.sub) {
                user = await User.findById(decodedToken.sub);
            } else if (decodedToken.username) {
                user = await User.findOne({ username: decodedToken.username });
            }

            if (user) {
                await User.updateOne(
                    { _id: user._id },
                    { $inc: { authVersion: 1 } },
                );
                invalidateAuthUser(user._id);
            }
        } catch (error) {
            // Logout debe seguir limpiando la cookie aunque el token esté expirado o sea inválido.
        }
    }

    res.clearCookie("authToken", {
        httpOnly: true,
        sameSite: "None",
        secure: true,
        path: "/",
    });

    return res.json({ success: true });
};

module.exports = {
    checkAuth,
    login,
    logout,
};
