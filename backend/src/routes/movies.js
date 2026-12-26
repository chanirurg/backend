
const express = require("express");
const prisma = require("../lib/prisma");
const { authenticate, authorize } = require("../middleware/auth");
const crypto = require("crypto");

const router = express.Router();

const allowedStatuses = ["DRAFT", "PUBLISHED", "ARCHIVED"];

const allowedFields = [
  "title",
  "synopsis",
  "durationMinutes",
  "releaseDate",
  "language",
  "ageRating",
  "posterUrl",
  "trailerUrl",
  "genres",
  "castMembers",
  "status",
];

const allowedSortFields = ["title", "releaseDate", "createdAt"];

function slugify(value) {
  const slug = value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

  return slug || `movie-${crypto.randomUUID()}`;
}

function isValidUuid(value) {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  );
}

function isValidUrl(value) {
  if (value === null || value === "") {return true;}
  if (typeof value !== "string") {return false;}

  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol);
  } catch {
    return false;
  }
}

function isValidDate(value) {
  if (typeof value !== "string") {return false;}
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {return false;}

  const date = new Date(`${value}T00:00:00.000Z`);

  return (
    !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
  );
}

function validateMovie(body, partial = false) {
  const errors = [];

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return ["Request body must be a valid JSON object."];
  }

  const unknownFields = Object.keys(body).filter(
    (field) => !allowedFields.includes(field)
  );

  if (unknownFields.length) {
    errors.push(`Unknown fields: ${unknownFields.join(", ")}`);
  }

  if (!partial || body.title !== undefined) {
    if (
      typeof body.title !== "string" ||
      !body.title.trim() ||
      body.title.trim().length > 200
    ) {
      errors.push("Title is required and must not exceed 200 characters.");
    }
  }

  if (body.synopsis !== undefined) {
    if (
      body.synopsis !== null &&
      (typeof body.synopsis !== "string" ||
        body.synopsis.length > 10000)
    ) {
      errors.push("Synopsis must be a string of at most 10000 characters.");
    }
  }

  if (body.durationMinutes !== undefined) {
    if (
      body.durationMinutes !== null &&
      (!Number.isInteger(body.durationMinutes) ||
        body.durationMinutes <= 0 ||
        body.durationMinutes > 1000)
    ) {
      errors.push("durationMinutes must be between 1 and 1000.");
    }
  }

  for (const field of ["language", "ageRating"]) {
    if (body[field] !== undefined) {
      if (
        body[field] !== null &&
        (typeof body[field] !== "string" ||
          !body[field].trim() ||
          body[field].length > 50)
      ) {
        errors.push(
          `${field} must be a non-empty string of at most 50 characters.`
        );
      }
    }
  }

  for (const field of ["posterUrl", "trailerUrl"]) {
    if (body[field] !== undefined && !isValidUrl(body[field])) {
      errors.push(`${field} must be a valid HTTP or HTTPS URL.`);
    }
  }

  for (const field of ["genres", "castMembers"]) {
    if (body[field] !== undefined) {
      if (
        !Array.isArray(body[field]) ||
        body[field].length > 50 ||
        !body[field].every(
          (item) =>
            typeof item === "string" &&
            item.trim().length > 0 &&
            item.length <= 100
        )
      ) {
        errors.push(
          `${field} must be an array of up to 50 non-empty strings.`
        );
      }
    }
  }

  if (body.status !== undefined) {
    if (!allowedStatuses.includes(body.status)) {
      errors.push("Status must be DRAFT, PUBLISHED or ARCHIVED.");
    }
  }

  if (body.releaseDate !== undefined) {
    if (body.releaseDate !== null && !isValidDate(body.releaseDate)) {
      errors.push("releaseDate must be a valid YYYY-MM-DD date.");
    }
  }

  return errors;
}

function buildMovieData(body) {
  const data = {};

  for (const field of allowedFields) {
    if (body[field] === undefined) {continue;}

    data[field] =
      typeof body[field] === "string"
        ? body[field].trim()
        : body[field];
  }

  if (body.releaseDate !== undefined) {
    data.releaseDate = body.releaseDate
      ? new Date(`${body.releaseDate}T00:00:00.000Z`)
      : null;
  }

  if (data.title !== undefined) {
    data.slug = slugify(data.title);
  }

  if (data.genres !== undefined) {
    data.genres = data.genres.map((item) => item.trim());
  }

  if (data.castMembers !== undefined) {
    data.castMembers = data.castMembers.map((item) => item.trim());
  }

  return data;
}

function parsePagination(query) {
  const pageValue = query.page ?? "1";
  const limitValue = query.limit ?? "12";

  if (
    !/^\d+$/.test(String(pageValue)) ||
    !/^\d+$/.test(String(limitValue))
  ) {
    return null;
  }

  const page = Number(pageValue);
  const limit = Number(limitValue);

  if (
    !Number.isSafeInteger(page) ||
    !Number.isSafeInteger(limit) ||
    page < 1 ||
    page > 1000000 ||
    limit < 1 ||
    limit > 50
  ) {
    return null;
  }

  return { page, limit };
}

// GET /api/movies
// Public listing with search, filters, sorting and pagination.
router.get("/", async (req, res, next) => {
  try {
    const pagination = parsePagination(req.query);

    if (!pagination) {
      return res.status(400).json({
        error: "Invalid pagination parameters.",
      });
    }

    const { page, limit } = pagination;

    const {
      q,
      genre,
      language,
      year,
      sortBy = "createdAt",
      order = "desc",
    } = req.query;

    for (const [field, value] of Object.entries({
      q,
      genre,
      language,
      year,
      sortBy,
      order,
    })) {
      if (value !== undefined && typeof value !== "string") {
        return res.status(400).json({
          error: `Invalid ${field} parameter.`,
        });
      }
    }

    if (q && q.trim().length > 200) {
      return res.status(400).json({
        error: "Search query cannot exceed 200 characters.",
      });
    }

    if (genre && genre.trim().length > 100) {
      return res.status(400).json({
        error: "Genre cannot exceed 100 characters.",
      });
    }

    if (language && language.trim().length > 50) {
      return res.status(400).json({
        error: "Language cannot exceed 50 characters.",
      });
    }

    if (!allowedSortFields.includes(sortBy)) {
      return res.status(400).json({
        error: "Invalid sortBy parameter.",
      });
    }

    if (!["asc", "desc"].includes(order)) {
      return res.status(400).json({
        error: "Order must be asc or desc.",
      });
    }

    const where = {
      status: "PUBLISHED",
    };

    if (q?.trim()) {
      const searchTerm = q.trim();

      where.OR = [
        {
          title: {
            contains: searchTerm,
            mode: "insensitive",
          },
        },
        {
          synopsis: {
            contains: searchTerm,
            mode: "insensitive",
          },
        },
      ];
    }

    if (genre?.trim()) {
      where.genres = {
        has: genre.trim(),
      };
    }

    if (language?.trim()) {
      where.language = {
        equals: language.trim(),
        mode: "insensitive",
      };
    }

    if (year !== undefined) {
      if (!/^\d{4}$/.test(year)) {
        return res.status(400).json({
          error: "Invalid year filter.",
        });
      }

      const parsedYear = Number(year);

      if (parsedYear < 1888 || parsedYear > 2200) {
        return res.status(400).json({
          error: "Year must be between 1888 and 2200.",
        });
      }

      where.releaseDate = {
        gte: new Date(`${parsedYear}-01-01T00:00:00.000Z`),
        lt: new Date(`${parsedYear + 1}-01-01T00:00:00.000Z`),
      };
    }

    const [movies, total] = await Promise.all([
      prisma.movie.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: {
          [sortBy]: order,
        },
        include: {
          _count: {
            select: {
              reviews: {
                where: {
                  status: "APPROVED",
                },
              },
            },
          },
        },
      }),

      prisma.movie.count({ where }),
    ]);

    return res.json({
      data: movies,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/movies/:id
// Public details with approved reviews and average rating.
router.get("/:id", async (req, res, next) => {
  try {
    if (!isValidUuid(req.params.id)) {
      return res.status(400).json({
        error: "Invalid movie ID.",
      });
    }

    const movie = await prisma.movie.findFirst({
      where: {
        id: req.params.id,
        status: "PUBLISHED",
      },
      include: {
        reviews: {
          where: {
            status: "APPROVED",
          },
          orderBy: {
            createdAt: "desc",
          },
          take: 50,
          include: {
            user: {
              select: {
                id: true,
                name: true,
              },
            },
          },
        },
      },
    });

    if (!movie) {
      return res.status(404).json({
        error: "Movie not found.",
      });
    }

    const [reviewCount, ratingAggregate] = await Promise.all([
      prisma.review.count({
        where: {
          movieId: movie.id,
          status: "APPROVED",
        },
      }),
      prisma.review.aggregate({
        where: {
          movieId: movie.id,
          status: "APPROVED",
        },
        _avg: {
          rating: true,
        },
      }),
    ]);

    return res.json({
      data: {
        ...movie,
        reviewCount,
        averageRating: Number(
          (ratingAggregate._avg.rating || 0).toFixed(1)
        ),
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/movies
// Admin creates a movie.
router.post(
  "/",
  authenticate,
  authorize("admin"),
  async (req, res, next) => {
    try {
      const errors = validateMovie(req.body);

      if (errors.length) {
        return res.status(400).json({
          error: "Validation failed.",
          details: errors,
        });
      }

      const data = buildMovieData(req.body);
      data.createdById = req.user.id;

      const movie = await prisma.movie.create({
        data,
      });

      return res.status(201).json({
        message: "Movie created successfully.",
        data: movie,
      });
    } catch (error) {
      if (error.code === "P2002") {
        return res.status(409).json({
          error: "A movie with this title or slug already exists.",
        });
      }

      next(error);
    }
  }
);

// PATCH /api/movies/:id
// Admin updates a movie.
router.patch(
  "/:id",
  authenticate,
  authorize("admin"),
  async (req, res, next) => {
    try {
      if (!isValidUuid(req.params.id)) {
        return res.status(400).json({
          error: "Invalid movie ID.",
        });
      }

      if (
        !req.body ||
        typeof req.body !== "object" ||
        Array.isArray(req.body) ||
        !Object.keys(req.body).length
      ) {
        return res.status(400).json({
          error: "At least one field is required.",
        });
      }

      const errors = validateMovie(req.body, true);

      if (errors.length) {
        return res.status(400).json({
          error: "Validation failed.",
          details: errors,
        });
      }

      const data = buildMovieData(req.body);

      const movie = await prisma.movie.update({
        where: {
          id: req.params.id,
        },
        data,
      });

      return res.json({
        message: "Movie updated successfully.",
        data: movie,
      });
    } catch (error) {
      if (error.code === "P2025") {
        return res.status(404).json({
          error: "Movie not found.",
        });
      }

      if (error.code === "P2002") {
        return res.status(409).json({
          error: "A movie with this title or slug already exists.",
        });
      }

      next(error);
    }
  }
);

// DELETE /api/movies/:id
// Admin archives a movie instead of permanently deleting it.
router.delete(
  "/:id",
  authenticate,
  authorize("admin"),
  async (req, res, next) => {
    try {
      if (!isValidUuid(req.params.id)) {
        return res.status(400).json({
          error: "Invalid movie ID.",
        });
      }

      const movie = await prisma.movie.update({
        where: {
          id: req.params.id,
        },
        data: {
          status: "ARCHIVED",
        },
      });

      return res.json({
        message: "Movie archived successfully.",
        data: movie,
      });
    } catch (error) {
      if (error.code === "P2025") {
        return res.status(404).json({
          error: "Movie not found.",
        });
      }

      next(error);
    }
  }
);

module.exports = router;
