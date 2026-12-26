
const express = require("express");
const prisma = require("../lib/prisma");
const { authenticate, authorize } = require("../middleware/auth");

const router = express.Router();

const REPORT_STATUSES = [
  "open",
  "in_review",
  "resolved",
  "dismissed",
];

const asyncHandler = (handler) => (req, res, next) => {
  Promise.resolve(handler(req, res, next)).catch(next);
};

const userSummary = {
  id: true,
  name: true,
  email: true,
  role: true,
};

const reportInclude = {
  reporter: {
    select: userSummary,
  },
  reported: {
    select: userSummary,
  },
  reviewer: {
    select: userSummary,
  },
};

router.use(authenticate);

// POST /api/reports
// Submit a report against another user.
router.post(
  "/",
  asyncHandler(async (req, res) => {
    const reportedUserId = String(req.body.reportedUserId || "").trim();
    const reason = String(req.body.reason || "").trim();
    const details = String(req.body.details || "").trim();

    if (!reportedUserId || !reason) {
      return res.status(400).json({
        error: "Reported user ID and reason are required",
      });
    }

    if (reportedUserId === req.user.id) {
      return res.status(400).json({
        error: "You cannot report yourself",
      });
    }

    if (reason.length < 3 || reason.length > 200) {
      return res.status(400).json({
        error: "Reason must contain between 3 and 200 characters",
      });
    }

    if (details.length > 5000) {
      return res.status(400).json({
        error: "Report details cannot exceed 5000 characters",
      });
    }

    const reportedUser = await prisma.user.findUnique({
      where: { id: reportedUserId },
      select: { id: true },
    });

    if (!reportedUser) {
      return res.status(404).json({
        error: "Reported user not found",
      });
    }

    const report = await prisma.report.create({
      data: {
        reporterId: req.user.id,
        reportedUserId,
        reason,
        details: details || null,
        status: "open",
      },
      include: reportInclude,
    });

    return res.status(201).json({
      message: "Report submitted successfully",
      report,
    });
  })
);

// GET /api/reports/mine
// Get reports submitted by the authenticated user.
router.get(
  "/mine",
  asyncHandler(async (req, res) => {
    const reports = await prisma.report.findMany({
      where: {
        reporterId: req.user.id,
      },
      include: reportInclude,
      orderBy: {
        createdAt: "desc",
      },
    });

    return res.json({
      count: reports.length,
      reports,
    });
  })
);

// GET /api/reports
// Admin and moderator only.
router.get(
  "/",
  authorize("admin", "moderator"),
  asyncHandler(async (req, res) => {
    const status = req.query.status;

    if (status && !REPORT_STATUSES.includes(status)) {
      return res.status(400).json({
        error: "Invalid report status",
        allowedStatuses: REPORT_STATUSES,
      });
    }

    const reports = await prisma.report.findMany({
      where: status ? { status } : {},
      include: reportInclude,
      orderBy: {
        createdAt: "desc",
      },
    });

    return res.json({
      count: reports.length,
      reports,
    });
  })
);

// PATCH /api/reports/:id
// Admin and moderator only.
router.patch(
  "/:id",
  authorize("admin", "moderator"),
  asyncHandler(async (req, res) => {
    const status = req.body.status;
    const moderatorNote = req.body.moderatorNote;

    const data = {};

    if (status !== undefined) {
      if (!REPORT_STATUSES.includes(status)) {
        return res.status(400).json({
          error: "Invalid report status",
          allowedStatuses: REPORT_STATUSES,
        });
      }

      data.status = status;
    }

    if (moderatorNote !== undefined) {
      if (typeof moderatorNote !== "string" || moderatorNote.length > 5000) {
        return res.status(400).json({
          error: "Moderator note must be a string of at most 5000 characters",
        });
      }

      data.moderatorNote = moderatorNote.trim() || null;
    }

    if (Object.keys(data).length === 0) {
      return res.status(400).json({
        error: "Provide a report status or moderator note to update",
      });
    }

    data.reviewedById = req.user.id;

    try {
      const report = await prisma.report.update({
        where: {
          id: req.params.id,
        },
        data,
        include: reportInclude,
      });

      return res.json({
        message: "Report updated successfully",
        report,
      });
    } catch (error) {
      if (error.code === "P2025") {
        return res.status(404).json({
          error: "Report not found",
        });
      }

      throw error;
    }
  })
);

module.exports = router;
