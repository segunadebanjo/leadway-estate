import { prisma } from '../db.js';
import { sealPending } from '../services/auditChain.js';

/** "LWE-0001 Ada Admin", kept on the entry so it still says who acted later. */
export const actorLabel = (u) => (u ? [u.membershipId, u.firstName, u.lastName].filter(Boolean).join(' ') || null : null);

/**
 * Record an executive action. `client` may be a transaction client so the entry
 * commits (or rolls back) with the change it describes. Entries are sealed into the
 * tamper-evident chain straight after (services/auditChain.js), or by the next run
 * when written inside a transaction.
 */
export async function audit(req, action, entity, entityId, details, client = prisma) {
  await client.auditLog.create({
    data: {
      actorId: req?.user?.id ?? null,
      actorLabel: actorLabel(req?.user),
      action,
      entity,
      entityId: entityId == null ? null : String(entityId),
      details: details ?? undefined,
      ip: req?.ip ?? null,
    },
  });
  if (client === prisma) sealPending().catch((err) => console.error(`[audit] sealing: ${err.message}`));
}
