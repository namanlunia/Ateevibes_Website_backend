import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';

const prisma = new PrismaClient();

const BLOCKED_PASSWORD_SHA256 = new Set([
  'ad89b64d66caa8e30e5d5ce4a9763f4ecc205814c412175f3e2c50027471426d',
  'dca3c4b909ce609ff9c33e704304bbda4bad5349098e4bfaa685323a1e8cdadf',
  'b0d8d8abeb78c85f6a06660f2f0d877c2a70396a36a21bad923368bd414e592b',
  '2f9f13b17065a70aea54b248ac0319977edba1bdbe852e7518f6e3e1ac5eed0a',
  '8c6976e5b5410415bde908bd4dee15dfb167a9c873fc4bb8a81f6f2ab448a918',
  '5e884898da28047151d0e56f8dc6292773603d0d6aabbdd62a11ef721d1542d8',
  'ef797c8118f02dfb649607dd5d3f8c7623048c9c063d532cc95c5ed7a898a64f',
  'ac0e7d037817094e9e0b4441f9bae3209d67b02fa484917065f71b16109a1a78',
  '33b130269322b4ae0a359a47c1299f66fb99be66b736fb88f088f6bf478b6ebf',
]);

async function bootstrapAdmin() {
  const isProd = process.env.NODE_ENV === 'production';
  const email = (process.env.ADMIN_EMAIL || process.env.ADMIN_BOOTSTRAP_EMAIL || '').trim().toLowerCase();
  let password = process.env.ADMIN_PASSWORD || process.env.ADMIN_BOOTSTRAP_PASSWORD || '';
  const name = process.env.ADMIN_NAME || process.env.ADMIN_BOOTSTRAP_NAME || 'Ateevibes Owner';

  if (isProd) {
    if (!email || !password) {
      throw new Error('FATAL: In production, ADMIN_EMAIL and ADMIN_PASSWORD must be provided via environment variables.');
    }
    if (password.length < 14) {
      throw new Error('FATAL: In production, ADMIN_PASSWORD must be at least 14 characters long.');
    }
    const hash = crypto.createHash('sha256').update(password).digest('hex');
    if (BLOCKED_PASSWORD_SHA256.has(hash)) {
      throw new Error('FATAL: ADMIN_PASSWORD matches a known blocked default password. Please choose a strong unique password.');
    }
  } else {
    if (!email) {
      console.warn('⚠️  ADMIN_EMAIL not set; using local development email admin@ateevibes.com');
    }
    if (!password) {
      password = crypto.randomBytes(12).toString('base64');
      console.log('--------------------------------------------------');
      console.log('🔑 GENERATED ONE-TIME LOCAL ADMIN CREDENTIALS:');
      console.log(`   Email:    ${email || 'admin@ateevibes.com'}`);
      console.log(`   Password: ${password}`);
      console.log('   (Set ADMIN_EMAIL and ADMIN_PASSWORD in .env to specify your own)');
      console.log('--------------------------------------------------');
    }
  }

  const finalEmail = email || 'admin@ateevibes.com';
  const salt = await bcrypt.genSalt(12);
  const passwordHash = await bcrypt.hash(password, salt);

  const user = await prisma.user.upsert({
    where: { email: finalEmail },
    update: {
      passwordHash,
      name,
      role: 'OWNER',
      isActive: true,
    },
    create: {
      email: finalEmail,
      passwordHash,
      name,
      role: 'OWNER',
      isActive: true,
    },
  });

  console.log(`✅ Success! Owner Admin active:`);
  console.log(`   ID:    ${user.id}`);
  console.log(`   Email: ${user.email}`);
  console.log(`   Role:  ${user.role}`);
  console.log(`   Name:  ${user.name}`);
}

bootstrapAdmin()
  .catch((err) => {
    console.error('Admin bootstrap failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
