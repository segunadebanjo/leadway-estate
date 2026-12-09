-- New enum values get their own migration: Postgres cannot use a value in
-- the transaction that adds it. IF NOT EXISTS makes a re-run harmless.
ALTER TYPE "Audience" ADD VALUE IF NOT EXISTS 'BLOCKS';
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'LANDLORD';
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'FACILITY_MANAGER';
ALTER TYPE "VisitorPassStatus" ADD VALUE IF NOT EXISTS 'REVOKED';
