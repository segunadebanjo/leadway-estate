// Who is who. Landlords are billed and served like residents (they own units),
// so every "member" query uses MEMBER_ROLES rather than RESIDENT alone.
export const MEMBER_ROLES = ['RESIDENT', 'LANDLORD'];
export const STAFF_ROLES = ['ADMIN', 'FACILITY_MANAGER', 'SECURITY'];
export const ALL_ROLES = ['RESIDENT', 'LANDLORD', 'FACILITY_MANAGER', 'SECURITY', 'ADMIN'];
export const isMember = (user) => MEMBER_ROLES.includes(user?.role);
export const memberRole = { in: MEMBER_ROLES };
