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

let server;
let baseUrl;

const userIds = [];
const movieIds = [];

let customerId;
let outsiderId;
let moderatorId;

let customerToken;
let outsiderToken;
let moderatorToken;

let publishedMovieId;
let archivedMovieId;
let reviewId;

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

function createToken(userId, role) {
  return jwt.sign(
    { sub: userId, role },
    process.env.JWT_SECRET,
    { expiresIn: "15m" }
  );
}

function assertSuccess(result, description) {
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${description} failed with HTTP ${result.status}: ${JSON.stringify(result.body)}`
  );
}

test("Cinebook Reviews and Watchlist APIs", async () => {
  try {
    // 1. Verify the isolated test database.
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

    // 2. Start the application on a temporary port.
    server = app.listen(0, "127.0.0.1");

    await new Promise((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });

    baseUrl = `http://127.0.0.1:${server.address().port}`;

    // 3. Create isolated test users.
    const customer = await prisma.user.create({
      data: {
        name: "Reviews Test Customer",
        email: `reviews.customer.${unique}@example.com`,
        passwordHash: "TEST_ONLY",
        role: "customer",
        isActive: true,
      },
    });

    customerId = customer.id;
    userIds.push(customer.id);

    const outsider = await prisma.user.create({
      data: {
        name: "Reviews Test Outsider",
        email: `reviews.outsider.${unique}@example.com`,
        passwordHash: "TEST_ONLY",
        role: "customer",
        isActive: true,
      },
    });

    outsiderId = outsider.id;
    userIds.push(outsider.id);

    const moderator = await prisma.user.create({
      data: {
        name: "Reviews Test Moderator",
        email: `reviews.moderator.${unique}@example.com`,
        passwordHash: "TEST_ONLY",
        role: "moderator",
        isActive: true,
      },
    });

    moderatorId = moderator.id;
    userIds.push(moderator.id);

    customerToken = createToken(customerId, "customer");
    outsiderToken = createToken(outsiderId, "customer");
    moderatorToken = createToken(moderatorId, "moderator");

    // 4. Create published and archived test movies.
    const publishedMovie = await prisma.movie.create({
      data: {
        title: `Reviews Published Movie ${unique}`,
        slug: `reviews-published-${unique}`,
        status: "PUBLISHED",
      },
    });

    publishedMovieId = publishedMovie.id;
    movieIds.push(publishedMovie.id);

    const archivedMovie = await prisma.movie.create({
      data: {
        title: `Reviews Archived Movie ${unique}`,
        slug: `reviews-archived-${unique}`,
        status: "ARCHIVED",
      },
    });

    archivedMovieId = archivedMovie.id;
    movieIds.push(archivedMovie.id);

    console.log("\nRunning Cinebook Reviews and Watchlist API tests...\n");

    // ========================================
    // REVIEWS API
    // ========================================

    // 5. Public review listing requires a valid movie ID.
    const invalidMovieId = await api("/api/reviews/movie/not-a-uuid");

    assert.equal(invalidMovieId.status, 400);

    const unpublishedMovieReviews = await api(
      `/api/reviews/movie/${archivedMovieId}`
    );

    assert.equal(unpublishedMovieReviews.status, 404);

    console.log("PASS: Public review listing validates movie IDs and visibility");

    // 6. Authentication is required to submit reviews.
    const unauthenticatedReview = await api(
      `/api/reviews/movie/${publishedMovieId}`,
      {
        method: "POST",
        body: { rating: 8 },
      }
    );

    assert.equal(unauthenticatedReview.status, 401);

    console.log("PASS: Review submission requires authentication");

    // 7. Validate review input.
    const invalidRating = await api(
      `/api/reviews/movie/${publishedMovieId}`,
      {
        method: "POST",
        token: customerToken,
        body: { rating: 11 },
      }
    );

    assert.equal(invalidRating.status, 400);

    const invalidComment = await api(
      `/api/reviews/movie/${publishedMovieId}`,
      {
        method: "POST",
        token: customerToken,
        body: { rating: 8, comment: 123 },
      }
    );

    assert.equal(invalidComment.status, 400);

    const unknownReviewField = await api(
      `/api/reviews/movie/${publishedMovieId}`,
      {
        method: "POST",
        token: customerToken,
        body: {
          rating: 8,
          status: "APPROVED",
        },
      }
    );

    assert.equal(unknownReviewField.status, 400);

    const invalidReviewMovie = await api(
      `/api/reviews/movie/${archivedMovieId}`,
      {
        method: "POST",
        token: customerToken,
        body: { rating: 8 },
      }
    );

    assert.equal(invalidReviewMovie.status, 404);

    console.log("PASS: Review validation and published-movie restrictions");

    // 8. Submit a review.
    const submission = await api(
      `/api/reviews/movie/${publishedMovieId}`,
      {
        method: "POST",
        token: customerToken,
        body: {
          rating: 9,
          comment: "  Excellent automated test review.  ",
        },
      }
    );

    assert.equal(submission.status, 201);
    assertSuccess(submission, "Submit review");

    reviewId = submission.body.data.id;

    assert.ok(reviewId);
    assert.equal(submission.body.data.rating, 9);
    assert.equal(submission.body.data.comment, "Excellent automated test review.");
    assert.equal(submission.body.data.status, "PENDING");
    assert.equal(submission.body.data.userId, customerId);

    console.log("PASS: Customer can submit a pending review");

    // 9. Duplicate review prevention.
    const duplicateReview = await api(
      `/api/reviews/movie/${publishedMovieId}`,
      {
        method: "POST",
        token: customerToken,
        body: { rating: 7 },
      }
    );

    assert.equal(duplicateReview.status, 409);

    console.log("PASS: Duplicate reviews are rejected");

    // 10. Public users must not see pending reviews.
    const pendingPublicReviews = await api(
      `/api/reviews/movie/${publishedMovieId}`
    );

    assertSuccess(pendingPublicReviews, "Public pending review listing");

    assert.ok(
      !pendingPublicReviews.body.data.some(
        (review) => review.id === reviewId
      )
    );

    console.log("PASS: Pending reviews are hidden from public users");

    // 11. Authentication and pagination for personal reviews.
    const unauthenticatedMine = await api("/api/reviews/mine");

    assert.equal(unauthenticatedMine.status, 401);

    const mine = await api("/api/reviews/mine? page=1&limit=5".replace("? ", "?"), {
      token: customerToken,
    });

    assertSuccess(mine, "Personal reviews");

    assert.ok(mine.body.data.some((review) => review.id === reviewId));
    assert.equal(mine.body.pagination.page, 1);
    assert.equal(mine.body.pagination.limit, 5);

    const invalidMinePage = await api("/api/reviews/mine?page=0", {
      token: customerToken,
    });

    assert.equal(invalidMinePage.status, 400);

    console.log("PASS: Personal reviews and pagination");

    // 12. Customers cannot access moderation endpoints.
    const forbiddenModerationList = await api(
      "/api/reviews/moderation",
      { token: customerToken }
    );

    assert.equal(forbiddenModerationList.status, 403);

    const unauthenticatedModerationList = await api(
      "/api/reviews/moderation"
    );

    assert.equal(unauthenticatedModerationList.status, 401);

    console.log("PASS: Review moderation requires moderator authorization");

    // 13. Moderator can view the moderation queue.
    const moderationQueue = await api(
      "/api/reviews/moderation?status=PENDING&page=1&limit=10",
      { token: moderatorToken }
    );

    assertSuccess(moderationQueue, "Moderation queue");

    assert.ok(
      moderationQueue.body.data.some(
        (review) => review.id === reviewId
      )
    );

    assert.ok(moderationQueue.body.pagination);

    const invalidModerationStatus = await api(
      "/api/reviews/moderation?status=INVALID",
      { token: moderatorToken }
    );

    assert.equal(invalidModerationStatus.status, 400);

    console.log("PASS: Moderator can view and filter the moderation queue");

    // 14. Validate moderation input.
    const invalidModeration = await api(
      `/api/reviews/${reviewId}/moderate`,
      {
        method: "PATCH",
        token: moderatorToken,
        body: { status: "PENDING" },
      }
    );

    assert.equal(invalidModeration.status, 400);

    const unknownModerationField = await api(
      `/api/reviews/${reviewId}/moderate`,
      {
        method: "PATCH",
        token: moderatorToken,
        body: {
          status: "APPROVED",
          userId: customerId,
        },
      }
    );

    assert.equal(unknownModerationField.status, 400);

    const oversizedModerationNote = await api(
      `/api/reviews/${reviewId}/moderate`,
      {
        method: "PATCH",
        token: moderatorToken,
        body: {
          status: "APPROVED",
          moderationNote: "x".repeat(1001),
        },
      }
    );

    assert.equal(oversizedModerationNote.status, 400);

    console.log("PASS: Moderation input validation");

    // 15. Moderator approves the review.
    const approval = await api(
      `/api/reviews/${reviewId}/moderate`,
      {
        method: "PATCH",
        token: moderatorToken,
        body: {
          status: "APPROVED",
          moderationNote: "Approved by automated test.",
        },
      }
    );

    assertSuccess(approval, "Approve review");

    assert.equal(approval.body.data.status, "APPROVED");
    assert.equal(approval.body.data.moderatedById, moderatorId);
    assert.ok(approval.body.data.moderatedAt);
    assert.equal(
      approval.body.data.moderationNote,
      "Approved by automated test."
    );

    console.log("PASS: Moderator can approve reviews");

    // 16. Approved reviews are publicly visible.
    const approvedPublicReviews = await api(
      `/api/reviews/movie/${publishedMovieId}`
    );

    assertSuccess(approvedPublicReviews, "Approved public reviews");

    assert.ok(
      approvedPublicReviews.body.data.some(
        (review) => review.id === reviewId
      )
    );

    const invalidPublicPagination = await api(
      `/api/reviews/movie/${publishedMovieId}?limit=100`
    );

    assert.equal(invalidPublicPagination.status, 400);

    console.log("PASS: Approved reviews are publicly visible");

    // 17. Review owner can edit their review.
    const forbiddenEdit = await api(`/api/reviews/${reviewId}`, {
      method: "PATCH",
      token: outsiderToken,
      body: { rating: 5 },
    });

    assert.equal(forbiddenEdit.status, 403);

    const ownerEdit = await api(`/api/reviews/${reviewId}`, {
      method: "PATCH",
      token: customerToken,
      body: {
        rating: 8,
        comment: "Updated automated test review.",
      },
    });

    assertSuccess(ownerEdit, "Owner review edit");

    assert.equal(ownerEdit.body.data.rating, 8);
    assert.equal(ownerEdit.body.data.status, "PENDING");
    assert.equal(ownerEdit.body.data.moderatedById, null);
    assert.equal(ownerEdit.body.data.moderatedAt, null);
    assert.equal(ownerEdit.body.data.moderationNote, null);

    console.log("PASS: Owner edits reset reviews to pending moderation");

    // 18. Reject invalid review updates.
    const emptyUpdate = await api(`/api/reviews/${reviewId}`, {
      method: "PATCH",
      token: customerToken,
      body: {},
    });

    assert.equal(emptyUpdate.status, 400);

    const unknownUpdate = await api(`/api/reviews/${reviewId}`, {
      method: "PATCH",
      token: customerToken,
      body: { status: "APPROVED" },
    });

    assert.equal(unknownUpdate.status, 400);

    const invalidUpdateId = await api("/api/reviews/not-a-uuid", {
      method: "PATCH",
      token: customerToken,
      body: { rating: 5 },
    });

    assert.equal(invalidUpdateId.status, 400);

    console.log("PASS: Review update validation");

    // 19. Moderator can approve the edited review again.
    const reapproval = await api(
      `/api/reviews/${reviewId}/moderate`,
      {
        method: "PATCH",
        token: moderatorToken,
        body: { status: "APPROVED" },
      }
    );

    assertSuccess(reapproval, "Reapprove edited review");
    assert.equal(reapproval.body.data.status, "APPROVED");

    // 20. Non-owner cannot delete another user's review.
    const forbiddenDelete = await api(`/api/reviews/${reviewId}`, {
      method: "DELETE",
      token: outsiderToken,
    });

    assert.equal(forbiddenDelete.status, 403);

    console.log("PASS: Review ownership restrictions");

    // ========================================
    // WATCHLIST API
    // ========================================

    // 21. Watchlist requires authentication.
    const unauthenticatedWatchlist = await api("/api/watchlist");

    assert.equal(unauthenticatedWatchlist.status, 401);

    const unauthenticatedAdd = await api(
      `/api/watchlist/${publishedMovieId}`,
      { method: "POST" }
    );

    assert.equal(unauthenticatedAdd.status, 401);

    console.log("PASS: Watchlist requires authentication");

    // 22. Invalid movie ID validation.
    const invalidWatchlistId = await api(
      "/api/watchlist/not-a-uuid",
      {
        method: "POST",
        token: customerToken,
      }
    );

    assert.equal(invalidWatchlistId.status, 400);

    console.log("PASS: Watchlist validates movie IDs");

    // 23. Cannot add unpublished or archived movies.
    const archivedAdd = await api(
      `/api/watchlist/${archivedMovieId}`,
      {
        method: "POST",
        token: customerToken,
      }
    );

    assert.equal(archivedAdd.status, 404);

    console.log("PASS: Watchlist only accepts published movies");

    // 24. Add a published movie to the watchlist.
    const addToWatchlist = await api(
      `/api/watchlist/${publishedMovieId}`,
      {
        method: "POST",
        token: customerToken,
      }
    );

    assert.equal(addToWatchlist.status, 201);
    assertSuccess(addToWatchlist, "Add to watchlist");

    assert.equal(
      addToWatchlist.body.data.userId,
      customerId
    );

    assert.equal(
      addToWatchlist.body.data.movie.id,
      publishedMovieId
    );

    console.log("PASS: Customer can add a published movie to watchlist");

    // 25. Duplicate watchlist entries are rejected.
    const duplicateWatchlist = await api(
      `/api/watchlist/${publishedMovieId}`,
      {
        method: "POST",
        token: customerToken,
      }
    );

    assert.equal(duplicateWatchlist.status, 409);

    console.log("PASS: Duplicate watchlist entries are rejected");

    // 26. List the customer's watchlist.
    const watchlist = await api(
      "/api/watchlist?page=1&limit=5",
      { token: customerToken }
    );

    assertSuccess(watchlist, "List watchlist");

    assert.ok(
      watchlist.body.data.some(
        (item) => item.movie.id === publishedMovieId
      )
    );

    assert.equal(watchlist.body.pagination.page, 1);
    assert.equal(watchlist.body.pagination.limit, 5);

    const outsiderWatchlist = await api(
      "/api/watchlist",
      { token: outsiderToken }
    );

    assertSuccess(outsiderWatchlist, "Outsider watchlist");

    assert.ok(
      !outsiderWatchlist.body.data.some(
        (item) => item.movie.id === publishedMovieId
      )
    );

    console.log("PASS: Watchlist is private to each user");

    // 27. Watchlist pagination validation.
    const invalidWatchlistPage = await api(
      "/api/watchlist?page=0",
      { token: customerToken }
    );

    assert.equal(invalidWatchlistPage.status, 400);

    const invalidWatchlistLimit = await api(
      "/api/watchlist?limit=51",
      { token: customerToken }
    );

    assert.equal(invalidWatchlistLimit.status, 400);

    console.log("PASS: Watchlist pagination validation");

    // 28. Remove a movie from the watchlist.
    const removeFromWatchlist = await api(
      `/api/watchlist/${publishedMovieId}`,
      {
        method: "DELETE",
        token: customerToken,
      }
    );

    assertSuccess(removeFromWatchlist, "Remove watchlist item");

    const missingWatchlistItem = await api(
      `/api/watchlist/${publishedMovieId}`,
      {
        method: "DELETE",
        token: customerToken,
      }
    );

    assert.equal(missingWatchlistItem.status, 404);

    console.log("PASS: Watchlist removal and missing-item handling");

    // 29. Owner can delete their review.
    const deleteReview = await api(`/api/reviews/${reviewId}`, {
      method: "DELETE",
      token: customerToken,
    });

    assertSuccess(deleteReview, "Delete review");

    const missingReview = await api(`/api/reviews/${reviewId}`, {
      method: "DELETE",
      token: customerToken,
    });

    assert.equal(missingReview.status, 404);

    console.log("PASS: Review owner can delete their review");

    console.log("\nAll Cinebook Reviews and Watchlist API checks passed.");
  } finally {
    // Stop the temporary HTTP server.
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }

    // Delete only movies created by this test.
    if (movieIds.length > 0) {
      await prisma.movie.deleteMany({
        where: { id: { in: movieIds } },
      });
    }

    // Delete only users created by this test.
    if (userIds.length > 0) {
      await prisma.user.deleteMany({
        where: { id: { in: userIds } },
      });
    }

    await prisma.$disconnect();
  }
});
