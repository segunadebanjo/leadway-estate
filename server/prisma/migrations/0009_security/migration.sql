-- AlterTable
ALTER TABLE "AuditLog" ADD COLUMN     "actorLabel" TEXT,
ADD COLUMN     "rowHash" TEXT,
ADD COLUMN     "seq" INTEGER;

-- AlterTable
ALTER TABLE "PasswordResetToken" ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'reset';

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "failedLogins" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "lockedUntil" TIMESTAMP(3),
ADD COLUMN     "mfaEnabledAt" TIMESTAMP(3),
ADD COLUMN     "mfaLastStep" INTEGER,
ADD COLUMN     "mfaRecoveryHashes" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "mfaSecret" TEXT,
ADD COLUMN     "passwordSetAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateTable
CREATE TABLE "KnownDevice" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "deviceHash" TEXT NOT NULL,
    "userAgent" TEXT,
    "lastIp" TEXT,
    "firstSeen" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeen" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "KnownDevice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "KnownDevice_userId_deviceHash_key" ON "KnownDevice"("userId", "deviceHash");

-- CreateIndex
CREATE UNIQUE INDEX "AuditLog_seq_key" ON "AuditLog"("seq");

-- AddForeignKey
ALTER TABLE "KnownDevice" ADD CONSTRAINT "KnownDevice_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- The append-only trigger from 0007 is replaced by audit_log_guard below, which also
-- allows sealing; it is dropped first so the back-fill can run.
DROP TRIGGER IF EXISTS "AuditLog_append_only" ON "AuditLog";

-- Who acted, kept as text so the entry still says so if the user record goes.
UPDATE "AuditLog" a SET "actorLabel" = u."membershipId" || ' ' || u."firstName" || ' ' || u."lastName"
FROM "User" u WHERE a."actorId" = u."id" AND a."actorLabel" IS NULL;

-- The audit log is append-only. An entry may be sealed once (seq and rowHash set from
-- empty), and its actorId may be blanked when the user record is removed; nothing else
-- may change, and nothing may be deleted. (TRUNCATE is left to the database owner.)
CREATE OR REPLACE FUNCTION audit_log_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Audit log entries cannot be deleted';
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."action" IS DISTINCT FROM OLD."action"
     OR NEW."entity" IS DISTINCT FROM OLD."entity"
     OR NEW."entityId" IS DISTINCT FROM OLD."entityId"
     OR NEW."details"::text IS DISTINCT FROM OLD."details"::text
     OR NEW."ip" IS DISTINCT FROM OLD."ip"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
     OR NEW."actorLabel" IS DISTINCT FROM OLD."actorLabel"
     OR (NEW."actorId" IS DISTINCT FROM OLD."actorId" AND NEW."actorId" IS NOT NULL) THEN
    RAISE EXCEPTION 'Audit log entries cannot be changed';
  END IF;
  IF (NEW."seq" IS DISTINCT FROM OLD."seq" OR NEW."rowHash" IS DISTINCT FROM OLD."rowHash")
     AND (OLD."seq" IS NOT NULL OR OLD."rowHash" IS NOT NULL OR NEW."seq" IS NULL OR NEW."rowHash" IS NULL) THEN
    RAISE EXCEPTION 'An audit log entry is sealed once';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_log_guard ON "AuditLog";
CREATE TRIGGER audit_log_guard BEFORE UPDATE OR DELETE ON "AuditLog"
FOR EACH ROW EXECUTE FUNCTION audit_log_guard();

-- Sign administrators out once, so their next sign-in asks them to set up two-step sign-in.
UPDATE "User" SET "tokenVersion" = "tokenVersion" + 1 WHERE "role" = 'ADMIN';
