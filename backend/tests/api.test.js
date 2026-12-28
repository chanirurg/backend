const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const dotenv = require("dotenv");

dotenv.config();

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is missing.");
}

if (!process.env.JWT_SECRET) {
  throw new Error("JWT_SECRET is missing.");
}

const databaseUrl = new URL(process.env.DATABASE_URL);
const configuredDatabase = databaseUrl.pathname
  .replace(/^\/+/, "")
  .split("/")[0];

if (!["cinebook_db", "cinebook_test_db"].includes(configuredDatabase)) {
  throw new Error(
    "Unexpected configured database. Refusing to run tests."
  );
}

// Always direct this test process to the isolated test database.
databaseUrl.pathname = "/cinebook_test_db";
process.env.DATABASE_URL = databaseUrl.toString();
process.env.NODE_ENV = "test";

const prisma = require("../src/lib/prisma");
const app = require("../src/app");

const password = "AutomatedTest@12345";
const newPassword = "AutomatedNew@12345";

const unique = crypto.randomUUID().replace(/-/g, "");
const email = `cinebook.automated.${unique}@example.com`;
const targetEmail = `cinebook.target.${unique}@example.com`;

let server;
let baseUrl;

let userId;
let targetUserId;
let reportId;

function findProperty(value, propertyName) {
  if (!value || typeof value !== "object") {
    return undefined;
  }

  if (
    Object.prototype.hasOwnProperty.call(value, propertyName) &&
    typeof value[propertyName] === "string"
  ) {
    return value[propertyName];
  }

  for (const child of Object.values(value)) {
    const found = findProperty(child, propertyName);

    if (found !== undefined) {
      return found;
    }
  }

  return undefined;
}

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

  const text = await response.text();

  let body;

  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { raw: text };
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

test("Cinebook authentication, users and reports API", async () => {
  try {
    // Start by verifying the actual database connection.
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

    // Start Express on an available temporary port.
    server = app.listen(0, "127.0.0.1");

    await new Promise((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });

    const address = server.address();
    baseUrl = `http://127.0.0.1:${address.port}`;

    console.log("\nRunning Cinebook API tests...\n");

    // 1. Registration
    const registration = await api("/api/auth/register", {
      method: "POST",
      body: {
        name: "Automated Test User",
        email,
        password,
      },
    });

    assertSuccess(registration, "Registration");

    const registrationToken = findProperty(
      registration.body,
      "token"
    );

    assert.ok(registrationToken, "Registration did not return a JWT.");

    const user = await prisma.user.findUnique({
      where: { email },
    });

    assert.ok(user, "Registered user was not saved in MongoDB.");

    userId = user.id;

    assert.equal(user.role, "customer");
    assert.equal(user.isActive, true);
    assert.ok(user.passwordHash !== password);

    console.log("PASS: User registration and password hashing");

    // 2. Duplicate registration
    const duplicate = await api("/api/auth/register", {
      method: "POST",
      body: {
        name: "Duplicate User",
        email,
        password,
      },
    });

    assert.equal(duplicate.status, 409);

    console.log("PASS: Duplicate registration rejected");

    // 3. Login
    const login = await api("/api/auth/login", {
      method: "POST",
      body: { email, password },
    });

    assertSuccess(login, "Login");

    const token = findProperty(login.body, "token");

    assert.ok(token, "Login did not return a JWT.");

    const invalidLogin = await api("/api/auth/login", {
      method: "POST",
      body: {
        email,
        password: "WrongPassword@123",
      },
    });

    assert.equal(invalidLogin.status, 401);

    console.log("PASS: Login and invalid-password rejection");

    // 4. Profile
    const profile = await api("/api/users/me", {
      token,
    });

    assertSuccess(profile, "Get profile");

    const profileUpdate = await api("/api/users/me", {
      method: "PATCH",
      token,
      body: {
        name: "Automated Updated User",
      },
    });

    assertSuccess(profileUpdate, "Update profile");

    const updatedUser = await prisma.user.findUnique({
      where: { id: userId },
    });

    assert.equal(updatedUser.name, "Automated Updated User");

    console.log("PASS: Authenticated profile retrieval and update");

    // 5. Password reset
    const forgot = await api("/api/auth/forgot-password", {
      method: "POST",
      body: { email },
    });

    assertSuccess(forgot, "Forgot password");

    const resetToken = findProperty(
      forgot.body,
      "resetToken"
    );

    assert.ok(
      resetToken,
      "No reset token returned. Check the test environment and development reset-token behavior."
    );


    const reset = await api("/api/auth/reset-password", {
      method: "POST",
      body: {
        token: resetToken,
        newPassword,
      },
    });

    assertSuccess(reset, "Reset password");

    const newLogin = await api("/api/auth/login", {
      method: "POST",
      body: {
        email,
        password: newPassword,
      },
    });

    assertSuccess(newLogin, "Login with new password");

    const oldLogin = await api("/api/auth/login", {
      method: "POST",
      body: {
        email,
        password,
      },
    });

    assert.equal(oldLogin.status, 401);

    const reusedToken = await api("/api/auth/reset-password", {
      method: "POST",
      body: {
        token: resetToken,
        newPassword: password,
      },
    });

    assert.equal(reusedToken.status, 400);

    console.log("PASS: Password reset, old-password rejection and token reuse prevention");

    // 6. Create a second user to be reported.
    const targetRegistration = await api("/api/auth/register", {
      method: "POST",
      body: {
        name: "Automated Target User",
        email: targetEmail,
        password,
      },
    });

    assertSuccess(targetRegistration, "Target user registration");

    const targetUser = await prisma.user.findUnique({
      where: { email: targetEmail },
    });

    assert.ok(targetUser);

    targetUserId = targetUser.id;

    // 7. Customer authorization
    const forbiddenUsers = await api("/api/users", {
      token,
    });

    assert.equal(forbiddenUsers.status, 403);

    const forbiddenReports = await api("/api/reports", {
      token,
    });

    assert.equal(forbiddenReports.status, 403);

    console.log("PASS: Customer cannot access admin-only endpoints");

    // 8. Submit and retrieve a report.
    const reportCreation = await api("/api/reports", {
      method: "POST",
      token,
      body: {
        reportedUserId: targetUserId,
        reason: "Inappropriate behavior",
        details: "Automated API test report.",
      },
    });

    assertSuccess(reportCreation, "Create report");

    const report = await prisma.report.findFirst({
      where: {
        reporterId: userId,
        reportedUserId: targetUserId,
        reason: "Inappropriate behavior",
      },
      orderBy: { createdAt: "desc" },
    });

    assert.ok(report, "Report was not saved.");

    reportId = report.id;

    assert.equal(report.status, "open");

    const myReports = await api("/api/reports/mine", {
      token,
    });

    assertSuccess(myReports, "Get my reports");

    console.log("PASS: Report submission and personal report listing");

    // 9. Change the database role to admin.
    // The existing JWT should use the current database role.
    await prisma.user.update({
      where: { id: userId },
      data: { role: "admin" },
    });

    const adminUsers = await api("/api/users", {
      token,
    });

    assertSuccess(adminUsers, "Admin user listing");

    assert.ok(
      !JSON.stringify(adminUsers.body).includes("passwordHash"),
      "Admin user listing exposed password hashes."
    );

    const adminReports = await api("/api/reports", {
      token,
    });

    assertSuccess(adminReports, "Admin report listing");

    // 10. Moderate the report.
    const moderation = await api(`/api/reports/${reportId}`, {
      method: "PATCH",
      token,
      body: {
        status: "resolved",
        moderatorNote: "Automated test moderation.",
      },
    });

    assertSuccess(moderation, "Moderate report");

    const resolvedReport = await prisma.report.findUnique({
      where: { id: reportId },
    });

    assert.equal(resolvedReport.status, "resolved");
    assert.equal(resolvedReport.reviewedById, userId);

    console.log("PASS: Admin user access and report moderation");

    // 11. Verify role changes take effect without issuing a new JWT.
    await prisma.user.update({
      where: { id: userId },
      data: { role: "customer" },
    });

    const demotedAccess = await api("/api/users", {
      token,
    });

    assert.equal(demotedAccess.status, 403);

    console.log("PASS: Database role changes immediately affect authorization");

    // 12. Verify inactive accounts cannot use existing tokens.
    const targetLogin = await api("/api/auth/login", {
      method: "POST",
      body: {
        email: targetEmail,
        password,
      },
    });

    assertSuccess(targetLogin, "Target user login");

    const targetToken = findProperty(targetLogin.body, "token");

    assert.ok(targetToken);

    await prisma.user.update({
      where: { id: targetUserId },
      data: { isActive: false },
    });

    const inactiveAccess = await api("/api/users/me", {
      token: targetToken,
    });

    assert.equal(inactiveAccess.status, 401);

    console.log("PASS: Inactive account access is rejected");

    console.log("\nAll Cinebook API checks passed.");
  } finally {
    // Stop the temporary HTTP server.
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }

    // Remove only records created by this test run.
    const testUserIds = [userId, targetUserId].filter(Boolean);

    if (testUserIds.length > 0) {
      await prisma.report.deleteMany({
        where: {
          OR: [
            { reporterId: { in: testUserIds } },
            { reportedUserId: { in: testUserIds } },
          ],
        },
      });

      await prisma.passwordResetToken.deleteMany({
        where: {
          userId: { in: testUserIds },
        },
      });

      await prisma.user.deleteMany({
        where: {
          id: { in: testUserIds },
        },
      });
    }

    await prisma.$disconnect();
  }
});
