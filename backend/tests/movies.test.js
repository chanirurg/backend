
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const dotenv = require("dotenv");

dotenv.config();

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is missing.");
}

if (!process.env.JWT_SECRET) {
  throw new Error("JWT_SECRET is missing.");
}

// Safety: tests must only use the dedicated test database.
const databaseUrl = new URL(process.env.DATABASE_URL);
const configuredDatabase = databaseUrl.pathname
  .replace(/^\/+/, "")
  .split("/")[0];

if (!["cinebook_db", "cinebook_test_db"].includes(configuredDatabase)) {
  throw new Error("Unexpected database. Refusing to run tests.");
}

databaseUrl.pathname = "/cinebook_test_db";
process.env.DATABASE_URL = databaseUrl.toString();
process.env.NODE_ENV = "test";

const prisma = require("../src/lib/prisma");
const app = require("../src/app");

const unique = crypto.randomUUID().replace(/-/g, "");
const adminEmail = `movies.admin.${unique}@example.com`;
const customerEmail = `movies.customer.${unique}@example.com`;
const movieTitle = `Automated Test Movie ${unique}`;

let server;
let baseUrl;
let adminId;
let customerId;
let movieId;

let adminToken;
let customerToken;

async function api(path, options = {}) {
  const headers = {};

  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method || "GET",
    headers,
    body:
      options.body === undefined
        ? undefined
        : JSON.stringify(options.body),
  });

  const responseText = await response.text();

  let body;

  try {
    body = responseText ? JSON.parse(responseText) : {};
  } catch {
    body = { raw: responseText };
  }

  return {
    status: response.status,
    body,
  };
}

function assertSuccess(result, description) {
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${description} failed with HTTP ${result.status}: ${JSON.stringify(result.body)}`
  );
}

test("Cinebook Movies API", async () => {
  try {
    // Verify that Prisma is connected to the isolated test database.
    const activeDatabase = new URL(process.env.DATABASE_URL)
      .pathname.replace(/^\/+/, "");

    assert.equal(
      activeDatabase,
      "cinebook_test_db",
      "Safety check failed: tests must use cinebook_test_db."
    );

    const databaseResult = await prisma.$runCommandRaw({ ping: 1 });

    assert.equal(
      databaseResult.ok,
      1,
      "MongoDB connection check failed."
    );

    // Start the Express application on a temporary port.
    server = app.listen(0, "127.0.0.1");

    await new Promise((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });

    baseUrl = `http://127.0.0.1:${server.address().port}`;

    // Create temporary test users.
    const admin = await prisma.user.create({
      data: {
        name: "Movies Test Admin",
        email: adminEmail,
        passwordHash: "MOVIES_TEST_ONLY",
        role: "admin",
        isActive: true,
      },
    });

    adminId = admin.id;

    const customer = await prisma.user.create({
      data: {
        name: "Movies Test Customer",
        email: customerEmail,
        passwordHash: "MOVIES_TEST_ONLY",
        role: "customer",
        isActive: true,
      },
    });

    customerId = customer.id;

    // Generate tokens compatible with the existing auth middleware.
    adminToken = jwt.sign(
      { sub: adminId, role: "admin" },
      process.env.JWT_SECRET,
      { expiresIn: "15m" }
    );

    customerToken = jwt.sign(
      { sub: customerId, role: "customer" },
      process.env.JWT_SECRET,
      { expiresIn: "15m" }
    );

    console.log("\nRunning Cinebook Movies API tests...\n");

    // 1. Public movie listing.
    const initialListing = await api("/api/movies");

    assertSuccess(initialListing, "Public movie listing");
    assert.ok(Array.isArray(initialListing.body.data));
    assert.ok(initialListing.body.pagination);

    console.log("PASS: Public movie listing");

    // 2. Authentication and authorization.
    const unauthenticatedCreate = await api("/api/movies", {
      method: "POST",
      body: { title: movieTitle },
    });

    assert.equal(unauthenticatedCreate.status, 401);

    const customerCreate = await api("/api/movies", {
      method: "POST",
      token: customerToken,
      body: { title: movieTitle },
    });

    assert.equal(customerCreate.status, 403);

    console.log("PASS: Movie creation requires admin authorization");

    // 3. Validation.
    const invalidMovie = await api("/api/movies", {
      method: "POST",
      token: adminToken,
      body: {
        title: "",
        durationMinutes: -10,
      },
    });

    assert.equal(invalidMovie.status, 400);

    const unknownField = await api("/api/movies", {
      method: "POST",
      token: adminToken,
      body: {
        title: movieTitle,
        createdById: customerId,
      },
    });

    assert.equal(unknownField.status, 400);

    console.log("PASS: Movie input validation");

    // 4. Create a published movie.
    const creation = await api("/api/movies", {
      method: "POST",
      token: adminToken,
      body: {
        title: movieTitle,
        synopsis: "Automated Movies API test synopsis.",
        durationMinutes: 120,
        releaseDate: "2025-06-15",
        language: "English",
        ageRating: "PG-13",
        posterUrl: "https://example.com/poster.jpg",
        trailerUrl: "https://example.com/trailer",
        genres: ["Action", "Drama"],
        castMembers: ["Test Actor", "Test Actress"],
        status: "PUBLISHED",
      },
    });

    assert.equal(creation.status, 201);
    assertSuccess(creation, "Create movie");

    assert.equal(creation.body.data.title, movieTitle);
    assert.equal(creation.body.data.status, "PUBLISHED");
    assert.equal(creation.body.data.createdById, adminId);

    movieId = creation.body.data.id;

    assert.ok(movieId);
    assert.ok(creation.body.data.slug);

    console.log("PASS: Admin can create a movie");

    // 5. Duplicate movie rejection.
    const duplicate = await api("/api/movies", {
      method: "POST",
      token: adminToken,
      body: {
        title: movieTitle,
        status: "PUBLISHED",
      },
    });

    assert.equal(duplicate.status, 409);

    console.log("PASS: Duplicate movie slug rejected");

    // 6. Public listing and pagination.
    const listing = await api(
      `/api/movies?q=${encodeURIComponent(movieTitle)}&page=1&limit=5`
    );

    assertSuccess(listing, "Search movies");

    assert.ok(
      listing.body.data.some((movie) => movie.id === movieId),
      "Created movie was not found in public listing."
    );

    assert.equal(listing.body.pagination.page, 1);
    assert.equal(listing.body.pagination.limit, 5);

    console.log("PASS: Movie search and pagination");

    // 7. Genre filter.
    const genreFilter = await api(
      "/api/movies?genre=Action"
    );

    assertSuccess(genreFilter, "Genre filter");

    assert.ok(
      genreFilter.body.data.some((movie) => movie.id === movieId)
    );

    console.log("PASS: Genre filtering");

    // 8. Language filter.
    const languageFilter = await api(
      "/api/movies?language=English"
    );

    assertSuccess(languageFilter, "Language filter");

    assert.ok(
      languageFilter.body.data.some((movie) => movie.id === movieId)
    );

    console.log("PASS: Language filtering");

    // 9. Release year filter.
    const yearFilter = await api(
      "/api/movies?year=2025"
    );

    assertSuccess(yearFilter, "Year filter");

    assert.ok(
      yearFilter.body.data.some((movie) => movie.id === movieId)
    );

    console.log("PASS: Release year filtering");

    // 10. Invalid pagination and sorting.
    const invalidPage = await api("/api/movies?page=0");
    assert.equal(invalidPage.status, 400);

    const invalidSort = await api("/api/movies?sortBy=password");
    assert.equal(invalidSort.status, 400);

    const invalidYear = await api("/api/movies?year=abcd");
    assert.equal(invalidYear.status, 400);

    console.log("PASS: Invalid search parameters rejected");

    // 11. Movie details.
    const details = await api(`/api/movies/${movieId}`);

    assertSuccess(details, "Movie details");

    assert.equal(details.body.data.id, movieId);
    assert.equal(details.body.data.title, movieTitle);
    assert.equal(details.body.data.reviewCount, 0);
    assert.equal(details.body.data.averageRating, 0);

    console.log("PASS: Public movie details");

    // 12. Invalid movie ID.
    const invalidId = await api("/api/movies/not-a-valid-uuid");

    assert.equal(invalidId.status, 400);

    console.log("PASS: Invalid movie ID rejected");

    // 13. Create an approved review directly for rating calculations.
    await prisma.review.create({
      data: {
        rating: 9,
        comment: "Automated approved review.",
        status: "APPROVED",
        userId: customerId,
        movieId,
      },
    });

    const detailsWithReview = await api(`/api/movies/${movieId}`);

    assertSuccess(detailsWithReview, "Movie details with review");

    assert.equal(detailsWithReview.body.data.reviewCount, 1);
    assert.equal(detailsWithReview.body.data.averageRating, 9);

    console.log("PASS: Approved review count and average rating");

    // 14. Update movie.
    const updatedTitle = `${movieTitle} Updated`;

    const update = await api(`/api/movies/${movieId}`, {
      method: "PATCH",
      token: adminToken,
      body: {
        title: updatedTitle,
        synopsis: "Updated automated test synopsis.",
        durationMinutes: 135,
      },
    });

    assertSuccess(update, "Update movie");

    assert.equal(update.body.data.title, updatedTitle);
    assert.equal(
      update.body.data.synopsis,
      "Updated automated test synopsis."
    );

    const databaseMovie = await prisma.movie.findUnique({
      where: { id: movieId },
    });

    assert.equal(databaseMovie.title, updatedTitle);

    console.log("PASS: Admin can update a movie");

    // 15. Reject invalid movie update.
    const invalidUpdate = await api(`/api/movies/${movieId}`, {
      method: "PATCH",
      token: adminToken,
      body: {
        durationMinutes: -5,
      },
    });

    assert.equal(invalidUpdate.status, 400);

    console.log("PASS: Invalid movie updates rejected");

    // 16. Reject updates from customers.
    const forbiddenUpdate = await api(`/api/movies/${movieId}`, {
      method: "PATCH",
      token: customerToken,
      body: {
        title: "Unauthorized Movie Update",
      },
    });

    assert.equal(forbiddenUpdate.status, 403);

    console.log("PASS: Only admins can update movies");

    // 17. Archive movie instead of permanently deleting it.
    const archive = await api(`/api/movies/${movieId}`, {
      method: "DELETE",
      token: adminToken,
    });

    assertSuccess(archive, "Archive movie");

    assert.equal(archive.body.data.status, "ARCHIVED");

    const archivedMovie = await prisma.movie.findUnique({
      where: { id: movieId },
    });

    assert.ok(archivedMovie);
    assert.equal(archivedMovie.status, "ARCHIVED");

    console.log("PASS: Admin can archive a movie");

    // 18. Archived movies must not appear in public listing.
    const archivedListing = await api(
      `/api/movies?q=${encodeURIComponent(updatedTitle)}`
    );

    assertSuccess(archivedListing, "Archived movie listing");

    assert.ok(
      !archivedListing.body.data.some((movie) => movie.id === movieId)
    );

    const archivedDetails = await api(`/api/movies/${movieId}`);

    assert.equal(archivedDetails.status, 404);

    console.log("PASS: Archived movies are hidden from public endpoints");

    console.log("\nAll Cinebook Movies API checks passed.");
  } finally {
    // Stop the temporary HTTP server.
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }

    // Delete only records created by this test run.
    if (movieId) {
      await prisma.movie.deleteMany({
        where: { id: movieId },
      });
    }

    const testUserIds = [adminId, customerId].filter(Boolean);

    if (testUserIds.length > 0) {
      await prisma.user.deleteMany({
        where: {
          id: { in: testUserIds },
        },
      });
    }

    await prisma.$disconnect();
  }
});
