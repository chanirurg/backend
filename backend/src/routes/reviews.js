
const express = require("express");
const prisma = require("../lib/prisma");
const { authenticate, authorize } = require("../middleware/auth");
const ensureDatabaseUser = require("../services/ensure-db-user");

const router = express.Router();

const moderationStatuses = ["APPROVED", "REJECTED", "HIDDEN"];
const reviewStatuses = ["PENDING", ...moderationStatuses];

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isValidUuid(value) {
  return typeof value === "string" && UUID_REGEX.test(value);
}

function getPagination(query) {
  const page = query.page === undefined ? 1 : Number(query.page);
  const limit = query.limit === undefined ? 10 : Number(query.limit);

  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 50
  ) {
    return null;
  }

  return {
    page,
    limit,
    skip: (page - 1) * limit,
  };
}

function sendPagination(res, data, page, limit, total) {
  return res.json({
    data,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  });
}

// GET /api/reviews/movie/:movieId
// Public: approved reviews for a published movie.
router.get("/movie/:movieId", async (req, res, next) => {
  try {
    if (!isValidUuid(req.params.movieId)) {
      return res.status(400).json({ error: "Invalid movie ID." });
    }

    const pagination = getPagination(req.query);

    if (!pagination) {
      return res.status(400).json({ error: "Invalid pagination parameters." });
    }

    const movie = await prisma.movie.findFirst({
      where: { id: req.params.movieId, status: "PUBLISHED" },
      select: { id: true },
    });

    if (!movie) {
      return res.status(404).json({ error: "Movie not found." });
    }

    const where = {
      movieId: movie.id,
      status: "APPROVED",
    };

    const [reviews, total] = await Promise.all([
      prisma.review.findMany({
        where,
        skip: pagination.skip,
        take: pagination.limit,
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          rating: true,
          comment: true,
          createdAt: true,
          updatedAt: true,
          user: {
            select: { id: true, name: true },
          },
        },
      }),
      prisma.review.count({ where }),
    ]);

    return sendPagination(
      res,
      reviews,
      pagination.page,
      pagination.limit,
      total
    );
  } catch (error) {
    next(error);
  }
});

// GET /api/reviews/mine
// Authenticated: current user's reviews.
router.get("/mine", authenticate, async (req, res, next) => {
  try {
    const pagination = getPagination(req.query);

    if (!pagination) {
      return res.status(400).json({ error: "Invalid pagination parameters." });
    }

    const dbUser = await ensureDatabaseUser(req.user);

    const where = { userId: dbUser.id };

    const [reviews, total] = await Promise.all([
      prisma.review.findMany({
        where,
        skip: pagination.skip,
        take: pagination.limit,
        include: {
          movie: {
            select: {
              id: true,
              title: true,
              posterUrl: true,
              status: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
      }),
      prisma.review.count({ where }),
    ]);

    return sendPagination(
      res,
      reviews,
      pagination.page,
      pagination.limit,
      total
    );
  } catch (error) {
    next(error);
  }
});

// POST /api/reviews/movie/:movieId
// Authenticated: submit a review for moderation.
router.post("/movie/:movieId", authenticate, async (req, res, next) => {
  try {
    if (!isValidUuid(req.params.movieId)) {
      return res.status(400).json({ error: "Invalid movie ID." });
    }

    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
      return res.status(400).json({ error: "Invalid request body." });
    }

    const unknownFields = Object.keys(req.body).filter(
      (key) => !["rating", "comment"].includes(key)
    );

    if (unknownFields.length) {
      return res.status(400).json({ error: "Unknown review fields." });
    }

    const { rating, comment } = req.body;

    if (!Number.isInteger(rating) || rating < 1 || rating > 10) {
      return res.status(400).json({
        error: "Rating must be an integer between 1 and 10.",
      });
    }

    if (
      comment !== undefined &&
      comment !== null &&
      typeof comment !== "string"
    ) {
      return res.status(400).json({ error: "Comment must be a string." });
    }

    if (typeof comment === "string" && comment.length > 2000) {
      return res.status(400).json({
        error: "Comment cannot exceed 2000 characters.",
      });
    }

    const movie = await prisma.movie.findFirst({
      where: { id: req.params.movieId, status: "PUBLISHED" },
      select: { id: true },
    });

    if (!movie) {
      return res.status(404).json({ error: "Published movie not found." });
    }

    const dbUser = await ensureDatabaseUser(req.user);

    const review = await prisma.review.create({
      data: {
        rating,
        comment: comment?.trim() || null,
        status: "PENDING",
        userId: dbUser.id,
        movieId: movie.id,
      },
    });

    return res.status(201).json({
      message: "Review submitted and awaiting moderation.",
      data: review,
    });
  } catch (error) {
    if (error.code === "P2002") {
      return res.status(409).json({
        error: "You have already reviewed this movie.",
      });
    }

    next(error);
  }
});

// PATCH /api/reviews/:id
// Owner can edit their review. Owner edits return to pending moderation.
router.patch("/:id", authenticate, async (req, res, next) => {
  try {
    if (!isValidUuid(req.params.id)) {
      return res.status(400).json({ error: "Invalid review ID." });
    }

    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
      return res.status(400).json({ error: "Invalid request body." });
    }

    const fields = Object.keys(req.body);

    if (!fields.length) {
      return res.status(400).json({ error: "At least one field is required." });
    }

    if (fields.some((key) => !["rating", "comment"].includes(key))) {
      return res.status(400).json({ error: "Unknown review fields." });
    }

    const { rating, comment } = req.body;

    if (
      rating !== undefined &&
      (!Number.isInteger(rating) || rating < 1 || rating > 10)
    ) {
      return res.status(400).json({
        error: "Rating must be an integer between 1 and 10.",
      });
    }

    if (
      comment !== undefined &&
      comment !== null &&
      typeof comment !== "string"
    ) {
      return res.status(400).json({ error: "Comment must be a string." });
    }

    if (typeof comment === "string" && comment.length > 2000) {
      return res.status(400).json({
        error: "Comment cannot exceed 2000 characters.",
      });
    }

    const dbUser = await ensureDatabaseUser(req.user);

    const existing = await prisma.review.findUnique({
      where: { id: req.params.id },
    });

    if (!existing) {
      return res.status(404).json({ error: "Review not found." });
    }

    const isModerator = ["admin", "moderator"].includes(dbUser.role);

    if (existing.userId !== dbUser.id && !isModerator) {
      return res.status(403).json({
        error: "You cannot edit this review.",
      });
    }

    const data = {};

    if (rating !== undefined) {data.rating = rating;}
    if (comment !== undefined) {data.comment = comment?.trim() || null;}

    if (!isModerator) {
      data.status = "PENDING";
      data.moderatedById = null;
      data.moderatedAt = null;
      data.moderationNote = null;
    }

    const review = await prisma.review.update({
      where: { id: existing.id },
      data,
    });

    return res.json({
      message: "Review updated successfully.",
      data: review,
    });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/reviews/:id
// Owner, admin or moderator can delete.
router.delete("/:id", authenticate, async (req, res, next) => {
  try {
    if (!isValidUuid(req.params.id)) {
      return res.status(400).json({ error: "Invalid review ID." });
    }

    const dbUser = await ensureDatabaseUser(req.user);

    const review = await prisma.review.findUnique({
      where: { id: req.params.id },
      select: { id: true, userId: true },
    });

    if (!review) {
      return res.status(404).json({ error: "Review not found." });
    }

    const isModerator = ["admin", "moderator"].includes(dbUser.role);

    if (review.userId !== dbUser.id && !isModerator) {
      return res.status(403).json({
        error: "You cannot delete this review.",
      });
    }

    await prisma.review.delete({ where: { id: review.id } });

    return res.json({ message: "Review deleted successfully." });
  } catch (error) {
    next(error);
  }
});

// GET /api/reviews/moderation
// Admin/moderator: paginated moderation queue.
router.get(
  "/moderation",
  authenticate,
  authorize("admin", "moderator"),
  async (req, res, next) => {
    try {
      const pagination = getPagination(req.query);

      if (!pagination) {
        return res.status(400).json({
          error: "Invalid pagination parameters.",
        });
      }

      const status = req.query.status || "PENDING";

      if (!reviewStatuses.includes(status)) {
        return res.status(400).json({
          error: "Invalid review status filter.",
        });
      }

      const where = { status };

      const [reviews, total] = await Promise.all([
        prisma.review.findMany({
          where,
          skip: pagination.skip,
          take: pagination.limit,
          include: {
            user: { select: { id: true, name: true, email: true } },
            movie: { select: { id: true, title: true } },
          },
          orderBy: { createdAt: "asc" },
        }),
        prisma.review.count({ where }),
      ]);

      return sendPagination(
        res,
        reviews,
        pagination.page,
        pagination.limit,
        total
      );
    } catch (error) {
      next(error);
    }
  }
);

// PATCH /api/reviews/:id/moderate
// Admin/moderator: approve, reject or hide a review.
router.patch(
  "/:id/moderate",
  authenticate,
  authorize("admin", "moderator"),
  async (req, res, next) => {
    try {
      if (!isValidUuid(req.params.id)) {
        return res.status(400).json({ error: "Invalid review ID." });
      }

      if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
        return res.status(400).json({ error: "Invalid request body." });
      }

      const fields = Object.keys(req.body);

      if (
        fields.some(
          (key) => !["status", "moderationNote"].includes(key)
        )
      ) {
        return res.status(400).json({
          error: "Unknown moderation fields.",
        });
      }

      const { status, moderationNote } = req.body;

      if (!moderationStatuses.includes(status)) {
        return res.status(400).json({
          error: "Status must be APPROVED, REJECTED or HIDDEN.",
        });
      }

      if (
        moderationNote !== undefined &&
        moderationNote !== null &&
        typeof moderationNote !== "string"
      ) {
        return res.status(400).json({
          error: "Moderation note must be a string.",
        });
      }

      if (
        typeof moderationNote === "string" &&
        moderationNote.length > 1000
      ) {
        return res.status(400).json({
          error: "Moderation note cannot exceed 1000 characters.",
        });
      }

      const dbModerator = await ensureDatabaseUser(req.user);

      const review = await prisma.review.update({
        where: { id: req.params.id },
        data: {
          status,
          moderationNote: moderationNote?.trim() || null,
          moderatedById: dbModerator.id,
          moderatedAt: new Date(),
        },
      });

      return res.json({
        message: `Review ${status.toLowerCase()} successfully.`,
        data: review,
      });
    } catch (error) {
      if (error.code === "P2025") {
        return res.status(404).json({ error: "Review not found." });
      }

      next(error);
    }
  }
);

module.exports = router;
