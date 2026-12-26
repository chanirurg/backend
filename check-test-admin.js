const bcrypt = require("bcryptjs");
const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient();

async function main() {
  const email = "cinebook.admin.test@example.com";

  const user = await prisma.user.findUnique({
    where: { email }
  });

  if (!user) {
    console.log("ADMIN ACCOUNT DOES NOT EXIST");
    return;
  }

  console.log("ACCOUNT FOUND:", {
    id: user.id,
    email: user.email,
    role: user.role,
    isActive: user.isActive
  });

  const passwordMatches = await bcrypt.compare(
    "AdminTest@12345",
    user.passwordHash
  );

  console.log("PASSWORD MATCHES:", passwordMatches);
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());

