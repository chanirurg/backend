
const express = require("express");
const bcrypt = require("bcryptjs");
const prisma = require("../lib/prisma");
const { authenticate, authorize } = require("../middleware/auth");

const router = express.Router();

const ALLOWED_ROLES = ["customer", "moderator", "admin"];

const asyncHandler = (handler) => (req, res, next) => {
  Promise.resolve(handler(req, res, next)).catch(next);
};

const userSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
};

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function validateName(name) {
  return typeof name === "string" && name.trim().length >= 2;
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function handleDuplicateEmail(error, res) {
  if (error.code === "P2002") {
    res.status(409).json({
      error: "Email is already registered",
    });
    return true;
  }

  return false;
}

// All user routes require authentication.
router.use(authenticate);

// GET /api/users/me
router.get(
  "/me",
  asyncHandler(async (req, res) => {
    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: userSelect,
    });

    if (!user) {
      return res.status(404).json({
        error: "User not found",
      });
    }

    return res.json({ user });
  })
);

// PATCH /api/users/me
router.patch(
  "/me",
  asyncHandler(async (req, res) => {
    const data = {};

    if (req.body.name !== undefined) {
      if (!validateName(req.body.name)) {
        return res.status(400).json({
          error: "Name must contain at least 2 characters",
        });
      }

      data.name = req.body.name.trim();
    }

    if (req.body.email !== undefined) {
      const email = normalizeEmail(req.body.email);

      if (!isValidEmail(email)) {
        return res.status(400).json({
          error: "A valid email address is required",
        });
      }

      data.email = email;
    }

    if (req.body.password !== undefined) {
      const currentPassword = String(req.body.currentPassword || "");
      const newPassword = String(req.body.password);

      if (newPassword.length < 8) {
        return res.status(400).json({
          error: "New password must contain at least 8 characters",
        });
      }

      if (!currentPassword) {
        return res.status(400).json({
          error: "Current password is required to change your password",
        });
      }

      const currentUser = await prisma.user.findUnique({
        where: { id: req.user.id },
      });

      if (!currentUser) {
        return res.status(404).json({
          error: "User not found",
        });
      }

      const passwordMatches = await bcrypt.compare(
        currentPassword,
        currentUser.passwordHash
      );

      if (!passwordMatches) {
        return res.status(401).json({
          error: "Current password is incorrect",
        });
      }

      data.passwordHash = await bcrypt.hash(newPassword, 12);
    }

    if (Object.keys(data).length === 0) {
      return res.status(400).json({
        error: "No valid profile fields provided",
      });
    }

    try {
      const updatedUser = await prisma.user.update({
        where: { id: req.user.id },
        data,
        select: userSelect,
      });

      return res.json({
        message: "Profile updated successfully",
        user: updatedUser,
      });
    } catch (error) {
      if (handleDuplicateEmail(error, res)) {return;}
      throw error;
    }
  })
);

// GET /api/users
// Admin only.
router.get(
  "/",
  authorize("admin"),
  asyncHandler(async (_req, res) => {
    const users = await prisma.user.findMany({
      select: userSelect,
      orderBy: { createdAt: "desc" },
    });

    return res.json({
      count: users.length,
      users,
    });
  })
);

// GET /api/users/:id
// Admin only.
router.get(
  "/:id",
  authorize("admin"),
  asyncHandler(async (req, res) => {
    const user = await prisma.user.findUnique({
      where: { id: req.params.id },
      select: userSelect,
    });

    if (!user) {
      return res.status(404).json({
        error: "User not found",
      });
    }

    return res.json({ user });
  })
);

// POST /api/users
// Admin only.
router.post(
  "/",
  authorize("admin"),
  asyncHandler(async (req, res) => {
    const name = String(req.body.name || "").trim();
    const email = normalizeEmail(req.body.email);
    const password = String(req.body.password || "");
    const role = req.body.role || "customer";

    if (!validateName(name) || !isValidEmail(email)) {
      return res.status(400).json({
        error: "A valid name and email address are required",
      });
    }

    if (password.length < 8) {
      return res.status(400).json({
        error: "Password must contain at least 8 characters",
      });
    }

    if (!ALLOWED_ROLES.includes(role)) {
      return res.status(400).json({
        error: "Invalid user role",
      });
    }

    if (
      req.body.isActive !== undefined &&
      typeof req.body.isActive !== "boolean"
    ) {
      return res.status(400).json({
        error: "isActive must be a boolean",
      });
    }

    const passwordHash = await bcrypt.hash(password, 12);

    try {
      const user = await prisma.user.create({
        data: {
          name,
          email,
          passwordHash,
          role,
          isActive: req.body.isActive ?? true,
        },
        select: userSelect,
      });

      return res.status(201).json({
        message: "User created successfully",
        user,
      });
    } catch (error) {
      if (handleDuplicateEmail(error, res)) {return;}
      throw error;
    }
  })
);

// PATCH /api/users/:id
// Admin only.
router.patch(
  "/:id",
  authorize("admin"),
  asyncHandler(async (req, res) => {
    const targetId = req.params.id;
    const data = {};

    if (req.body.name !== undefined) {
      if (!validateName(req.body.name)) {
        return res.status(400).json({
          error: "Name must contain at least 2 characters",
        });
      }

      data.name = req.body.name.trim();
    }

    if (req.body.email !== undefined) {
      const email = normalizeEmail(req.body.email);

      if (!isValidEmail(email)) {
        return res.status(400).json({
          error: "A valid email address is required",
        });
      }

      data.email = email;
    }

    if (req.body.role !== undefined) {
      if (!ALLOWED_ROLES.includes(req.body.role)) {
        return res.status(400).json({
          error: "Invalid user role",
        });
      }

      if (targetId === req.user.id && req.body.role !== "admin") {
        return res.status(400).json({
          error: "You cannot change your own administrator role",
        });
      }

      data.role = req.body.role;
    }

    if (req.body.isActive !== undefined) {
      if (typeof req.body.isActive !== "boolean") {
        return res.status(400).json({
          error: "isActive must be a boolean",
        });
      }

      if (targetId === req.user.id && req.body.isActive === false) {
        return res.status(400).json({
          error: "You cannot deactivate your own account",
        });
      }

      data.isActive = req.body.isActive;
    }

    if (req.body.password !== undefined) {
      const password = String(req.body.password);

      if (password.length < 8) {
        return res.status(400).json({
          error: "Password must contain at least 8 characters",
        });
      }

      data.passwordHash = await bcrypt.hash(password, 12);
    }

    if (Object.keys(data).length === 0) {
      return res.status(400).json({
        error: "No valid update fields provided",
      });
    }

    try {
      const user = await prisma.user.update({
        where: { id: targetId },
        data,
        select: userSelect,
      });

      return res.json({
        message: "User updated successfully",
        user,
      });
    } catch (error) {
      if (error.code === "P2025") {
        return res.status(404).json({
          error: "User not found",
        });
      }

      if (handleDuplicateEmail(error, res)) {return;}
      throw error;
    }
  })
);

// DELETE /api/users/:id
// Admin only.
router.delete(
  "/:id",
  authorize("admin"),
  asyncHandler(async (req, res) => {
    const targetId = req.params.id;

    if (targetId === req.user.id) {
      return res.status(400).json({
        error: "You cannot delete your own account",
      });
    }

    try {
      await prisma.user.delete({
        where: { id: targetId },
      });

      return res.json({
        message: "User deleted successfully",
      });
    } catch (error) {
      if (error.code === "P2025") {
        return res.status(404).json({
          error: "User not found",
        });
      }

      throw error;
    }
  })
);

module.exports = router;
