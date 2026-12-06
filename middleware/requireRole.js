const requireRole = (...allowedRoles) => {
    return (req, res, next) => {
        if (!req.user) {
            return res.status(401).json({
                success: false,
                error: "Autenticación requerida",
            });
        }

        const role = req.user.role || "USER";

        if (!allowedRoles.includes(role)) {
            return res.status(403).json({
                success: false,
                error: "Permisos insuficientes",
            });
        }

        return next();
    };
};

module.exports = requireRole;
