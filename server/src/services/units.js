import { prisma } from '../db.js';
import { forbidden, notFound } from '../lib/errors.js';
import { isMember } from '../lib/roles.js';

// Unit scoping. A member reaches only units they currently occupy (own or
// rent); a landlord also sees who lives in their units. Staff (admin,
// facility manager, security) are estate-wide. A unitId coming from a request
// is never trusted: it is checked here against the signed-in user.

export const unitLabel = (u) => (u ? `${u.block?.name ? `${u.block.name}, ` : ''}${u.label}` : '');
export const unitSelect = { id: true, label: true, unitType: true, block: { select: { id: true, name: true, kind: true } } };

/** Open occupancies of the user, with their units. */
export function myOccupancies(userId, client = prisma) {
  return client.occupancy.findMany({
    where: { userId, endDate: null, unit: { isActive: true } },
    include: { unit: { select: unitSelect } },
    orderBy: [{ residesHere: 'desc' }, { startDate: 'asc' }],
  });
}

export async function myUnitIds(userId, client = prisma) {
  return (await myOccupancies(userId, client)).map((o) => o.unitId);
}

/**
 * The unit a member acts for. With an id: it must be one of theirs. Without:
 * their first unit, or null if they have none (the action is then member-level).
 */
export async function resolveMemberUnit(user, unitId, client = prisma) {
  const occ = await myOccupancies(user.id, client);
  if (unitId == null) return occ[0]?.unit ?? null;
  const hit = occ.find((o) => o.unitId === unitId);
  if (!hit) throw forbidden('That unit is not one of yours');
  return hit.unit;
}

/** For staff any active unit; for members only their own. */
export async function resolveUnitFor(user, unitId, client = prisma) {
  if (isMember(user)) return resolveMemberUnit(user, unitId, client);
  if (unitId == null) return null;
  const unit = await client.unit.findUnique({ where: { id: unitId }, select: unitSelect });
  if (!unit) throw notFound('Unit not found');
  return unit;
}

/** Keep the member's printed plot/street in step with their home unit. */
export async function syncAddress(userId, client = prisma) {
  const [home] = await client.occupancy.findMany({
    where: { userId, endDate: null },
    include: { unit: { include: { block: true } } },
    orderBy: [{ residesHere: 'desc' }, { startDate: 'asc' }],
    take: 1,
  });
  if (!home) return;
  await client.user.update({
    where: { id: userId },
    data: { plotNumber: home.unit.label, street: home.unit.block.name, occupancyType: home.kind },
  });
}
