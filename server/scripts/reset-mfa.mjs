// Clears two-step sign-in for one account, for an administrator who has lost both
// their phone and their recovery codes and has no other administrator to do it.
// Run on the server (e.g. Railway's shell):  npm run admin:reset-mfa -- someone@example.com
// They are signed out and asked to set it up again at their next sign-in.
import { prisma } from '../src/db.js';

const email = String(process.argv[2] || '').trim().toLowerCase();
if (!email) {
  console.error('Usage: npm run admin:reset-mfa -- <email>');
  process.exit(1);
}
const user = await prisma.user.findUnique({ where: { email } });
if (!user) {
  console.error(`No account with the email ${email}`);
  await prisma.$disconnect();
  process.exit(1);
}
await prisma.user.update({
  where: { id: user.id },
  data: { mfaEnabledAt: null, mfaSecret: null, mfaLastStep: null, mfaRecoveryHashes: [], failedLogins: 0, lockedUntil: null, tokenVersion: { increment: 1 } },
});
await prisma.auditLog.create({ data: { action: 'auth.mfa_reset_script', entity: 'User', entityId: String(user.id), actorLabel: 'Server script (admin:reset-mfa)' } });
console.log(`Two-step sign-in cleared for ${user.firstName} ${user.lastName} (${email}). They will set it up again at their next sign-in.`);
await prisma.$disconnect();
