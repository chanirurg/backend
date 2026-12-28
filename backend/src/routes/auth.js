
const crypto = require("crypto");
const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const rateLimit = require("express-rate-limit");
const prisma = require("../lib/prisma");

const router = express.Router();

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
});

const asyncHandler = (handler) => (req, res, next) => {
  Promise.resolve(handler(req, res, next)).catch(next);
};

function getJwtSecret() {
  if (!process.env.JWT_SECRET) {
    throw new Error("JWT_SECRET is not configured.");
  }

  return process.env.JWT_SECRET;
}

function signToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      role: user.role,
      email: user.email,
    },
    getJwtSecret(),
    {
      expiresIn: process.env.JWT_EXPIRES_IN || "1d",
    }
  );
}

function sanitizeUser(user) {
  const {
    passwordHash,
    ...safeUser
  } = user;

  return safeUser;
}

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

// POST /api/auth/register
router.post(
  "/register",
  authLimiter,
  asyncHandler(async (req, res) => {
    const name = String(req.body.name || "").trim();
    const email = normalizeEmail(req.body.email);
    const password = String(req.body.password || "");

    if (!name || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({
        error: "A valid name and email address are required",
      });
    }

    if (password.length < 8) {
      return res.status(400).json({
        error: "Password must contain at least 8 characters",
      });
    }

    const passwordHash = await bcrypt.hash(password, 12);

    try {
      const user = await prisma.user.create({
        data: {
          name,
          email,
          passwordHash,
          role: "customer",
          isActive: true,
        },
      });

      const token = signToken(user);

      return res.status(201).json({
        message: "Registration successful",
        token,
        user: sanitizeUser(user),
      });
    } catch (error) {
      if (error.code === "P2002") {
        return res.status(409).json({
          error: "Email is already registered",
        });
      }

      throw error;
    }
  })
);

// POST /api/auth/login
router.post(
  "/login",
  authLimiter,
  asyncHandler(async (req, res) => {
    const email = normalizeEmail(req.body.email);
    const password = String(req.body.password || "");

    if (!email || !password) {
      return res.status(400).json({
        error: "Email and password are required",
      });
    }

    const user = await prisma.user.findUnique({
      where: { email },
    });

    if (!user) {
      return res.status(401).json({
        error: "Invalid email or password",
      });
    }

    const passwordMatches = await bcrypt.compare(
      password,
      user.passwordHash
    );

    if (!passwordMatches) {
      return res.status(401).json({
        error: "Invalid email or password",
      });
    }

    if (!user.isActive) {
      return res.status(403).json({
        error: "Account is suspended",
      });
    }

    const token = signToken(user);

    return res.json({
      message: "Login successful",
      token,
      user: sanitizeUser(user),
    });
  })
);

// POST /api/auth/forgot-password
router.post(
  "/forgot-password",
  authLimiter,
  asyncHandler(async (req, res) => {
    const email = normalizeEmail(req.body.email);

    const genericResponse = {
      message:
        "If an account exists for that email, password reset instructions will be provided.",
    };

    if (!email) {
      return res.json(genericResponse);
    }

    const user = await prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });

    if (!user) {
      return res.json(genericResponse);
    }

    const rawToken = crypto.randomBytes(32).toString("hex");
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

    await prisma.$transaction([
      prisma.passwordResetToken.updateMany({
        where: {
          userId: user.id,
          OR: [{ usedAt: null }, { usedAt: { isSet: false } }],
        },
        data: {
          usedAt: new Date(),
        },
      }),
      prisma.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash,
          expiresAt,
        },
      }),
    ]);

    // Development only: production must deliver this token by email.
    if (process.env.NODE_ENV !== "production") {
      return res.json({
        ...genericResponse,
        resetToken: rawToken,
        resetUrl: `${
          process.env.CLIENT_URL || "http://localhost:5173"
        }/reset-password?token=${rawToken}`,
      });
    }

    return res.json(genericResponse);
  })
);

// POST /api/auth/reset-password
router.post(
  "/reset-password",
  authLimiter,
  asyncHandler(async (req, res) => {
    const token = String(req.body.token || "").trim();
    const newPassword = String(req.body.newPassword || "");

    if (!token || newPassword.length < 8) {
      return res.status(400).json({
        error:
          "A valid reset token and a password of at least 8 characters are required",
      });
    }

    const tokenHash = hashToken(token);
    const now = new Date();

    const resetRecord = await prisma.passwordResetToken.findFirst({
      where: {
        tokenHash,
        OR: [{ usedAt: null }, { usedAt: { isSet: false } }],
        expiresAt: { gt: now },
      },
    });

    if (!resetRecord) {
      return res.status(400).json({
        error: "Reset token is invalid or expired",
      });
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);

    const result = await prisma.$transaction(async (tx) => {
      const claimedToken = await tx.passwordResetToken.updateMany({
        where: {
          id: resetRecord.id,
          OR: [{ usedAt: null }, { usedAt: { isSet: false } }],
          expiresAt: { gt: now },
        },
        data: {
          usedAt: now,
        },
      });

      if (claimedToken.count !== 1) {
        return false;
      }

      await tx.user.update({
        where: { id: resetRecord.userId },
        data: { passwordHash },
      });

      // Invalidate any other outstanding reset tokens for this user.
      await tx.passwordResetToken.updateMany({
        where: {
          userId: resetRecord.userId,
          OR: [{ usedAt: null }, { usedAt: { isSet: false } }],
        },
        data: {
          usedAt: now,
        },
      });

      return true;
    });

    if (!result) {
      return res.status(400).json({
        error: "Reset token is invalid or expired",
      });
    }

    return res.json({
      message: "Password has been reset successfully",
    });
  })
);

module.exports = router;
