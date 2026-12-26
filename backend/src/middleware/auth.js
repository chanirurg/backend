
const jwt = require("jsonwebtoken");
const prisma = require("../lib/prisma");

function authenticate(req, res, next) {
  const authHeader = req.headers.authorization || "";
  const [scheme, token] = authHeader.trim().split(/\s+/);

  if (scheme !== "Bearer" || !token) {
    return res.status(401).json({
      error: "Authentication token required",
    });
  }

  if (!process.env.JWT_SECRET) {
    return next(new Error("JWT_SECRET is not configured."));
  }

  let payload;

  try {
    payload = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    return res.status(401).json({
      error: "Invalid or expired token",
    });
  }

  if (!payload.sub) {
    return res.status(401).json({
      error: "Invalid authentication token",
    });
  }

  prisma.user
    .findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        createdAt: true,
        updatedAt: true,
      },
    })
    .then((user) => {
      if (!user || !user.isActive) {
        return res.status(401).json({
          error: "Account not found or inactive",
        });
      }

      // Always use the current database role, not the JWT role.
      req.user = user;

      return next();
    })
    .catch(next);
}

function authorize(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        error: "Unauthorized",
      });
    }

    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        error: "Forbidden: insufficient permissions",
      });
    }

    return next();
  };
}

module.exports = {
  authenticate,
  authorize,
};
