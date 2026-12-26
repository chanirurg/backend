
const express = require("express");
const prisma = require("../lib/prisma");
const { authenticate } = require("../middleware/auth");
const ensureDatabaseUser = require("../services/ensure-db-user");

const router = express.Router();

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

  return { page, limit, skip: (page - 1) * limit };
}

// GET /api/watchlist
// List the authenticated user's published watchlist movies.
router.get("/", authenticate, async (req, res, next) => {
  try {
    const pagination = getPagination(req.query);

    if (!pagination) {
      return res.status(400).json({
        error: "Invalid pagination parameters.",
      });
    }

    const dbUser = await ensureDatabaseUser(req.user);

    const where = {
      userId: dbUser.id,
      movie: { status: "PUBLISHED" },
    };

    const [items, total] = await Promise.all([
      prisma.watchlist.findMany({
        where,
        skip: pagination.skip,
        take: pagination.limit,
        include: {
          movie: {
            select: {
              id: true,
              title: true,
              synopsis: true,
              durationMinutes: true,
              releaseDate: true,
              language: true,
              ageRating: true,
              posterUrl: true,
              genres: true,
              status: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
      }),
      prisma.watchlist.count({ where }),
    ]);

    return res.json({
      data: items,
      pagination: {
        page: pagination.page,
        limit: pagination.limit,
        total,
        totalPages: Math.ceil(total / pagination.limit),
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/watchlist/:movieId
// Add a published movie to the authenticated user's watchlist.
router.post("/:movieId", authenticate, async (req, res, next) => {
  try {
    if (!isValidUuid(req.params.movieId)) {
      return res.status(400).json({ error: "Invalid movie ID." });
    }

    const dbUser = await ensureDatabaseUser(req.user);

    const movie = await prisma.movie.findFirst({
      where: {
        id: req.params.movieId,
        status: "PUBLISHED",
      },
      select: { id: true },
    });

    if (!movie) {
      return res.status(404).json({
        error: "Published movie not found.",
      });
    }

    const item = await prisma.watchlist.create({
      data: {
        userId: dbUser.id,
        movieId: movie.id,
      },
      include: {
        movie: {
          select: {
            id: true,
            title: true,
            posterUrl: true,
          },
        },
      },
    });

    return res.status(201).json({
      message: "Movie added to your watchlist.",
      data: item,
    });
  } catch (error) {
    if (error.code === "P2002") {
      return res.status(409).json({
        error: "This movie is already in your watchlist.",
      });
    }

    next(error);
  }
});

// DELETE /api/watchlist/:movieId
// Remove a movie from the authenticated user's watchlist.
router.delete("/:movieId", authenticate, async (req, res, next) => {
  try {
    if (!isValidUuid(req.params.movieId)) {
      return res.status(400).json({ error: "Invalid movie ID." });
    }

    const dbUser = await ensureDatabaseUser(req.user);

    const item = await prisma.watchlist.findUnique({
      where: {
        userId_movieId: {
          userId: dbUser.id,
          movieId: req.params.movieId,
        },
      },
    });

    if (!item) {
      return res.status(404).json({
        error: "This movie is not in your watchlist.",
      });
    }

    await prisma.watchlist.delete({
      where: { id: item.id },
    });

    return res.json({
      message: "Movie removed from your watchlist.",
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
