import { PrismaClient } from '@prisma/client';

declare global {
  // eslint-disable-next-line no-var
  var __siaPrisma: PrismaClient | undefined;
}

export const prisma =
  global.__siaPrisma ||
  new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  });

if (process.env.NODE_ENV !== 'production') {
  global.__siaPrisma = prisma;
}
