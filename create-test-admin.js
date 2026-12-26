const bcrypt = require("bcryptjs");
const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient();

async function main() {
  const email = "cinebook.admin.test@example.com";
  const passwordHash = await bcrypt.hash("AdminTest@12345", 12);

  const user = await prisma.user.upsert({
    where: { email },
    update: {
      role: "admin",
      isActive: true
    },
    create: {
      name: "Cinebook Admin Test",
      email,
      passwordHash,
      role: "admin",
      isActive: true
    },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      isActive: true
    }
  });

  console.log("ADMIN ACCOUNT CREATED:");
  console.log(JSON.stringify(user, null, 2));
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

