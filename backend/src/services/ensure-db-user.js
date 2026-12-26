const prisma = require("../lib/prisma");

/**
 * Resolve an authenticated user using their trusted database ID.
 * Never create accounts or overwrite profile, role, or account status here.
 */
async function ensureDatabaseUser(user) {
  if (!user?.id) {
    const error = new Error("Authenticated user ID is missing.");
    error.statusCode = 401;
    throw error;
  }

  const dbUser = await prisma.user.findUnique({
    where: {
      id: user.id,
    },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      isActive: true,
    },
  });

  if (!dbUser || !dbUser.isActive) {
    const error = new Error("Account not found or inactive.");
    error.statusCode = 401;
    throw error;
  }

  return dbUser;
}

module.exports = ensureDatabaseUser;
