-- Units & occupancy, pass types and gate log, utility readings, work orders,
-- amenities, notice targeting, incidents, and append-only audit tables.
-- Additive and re-runnable: nothing existing is dropped or rewritten.

-- CreateEnum
DO $$ BEGIN CREATE TYPE "FeeCategory" AS ENUM ('DUES', 'SECURITY', 'WASTE', 'WATER', 'POWER', 'AMENITY', 'OTHER'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- CreateEnum
DO $$ BEGIN CREATE TYPE "WorkPriority" AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- CreateEnum
DO $$ BEGIN CREATE TYPE "PassKind" AS ENUM ('GUEST', 'DELIVERY', 'ARTISAN', 'STAFF'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- CreateEnum
DO $$ BEGIN CREATE TYPE "GateDirection" AS ENUM ('IN', 'OUT'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- CreateEnum
DO $$ BEGIN CREATE TYPE "BlockKind" AS ENUM ('COURT', 'STREET', 'BUILDING'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- CreateEnum
DO $$ BEGIN CREATE TYPE "BookingStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- CreateEnum
DO $$ BEGIN CREATE TYPE "DepositStatus" AS ENUM ('NONE', 'HELD', 'REFUNDED', 'FORFEITED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- CreateEnum
DO $$ BEGIN CREATE TYPE "Severity" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- CreateEnum
DO $$ BEGIN CREATE TYPE "IncidentStatus" AS ENUM ('OPEN', 'INVESTIGATING', 'RESOLVED', 'CLOSED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.



-- AlterTable
ALTER TABLE "Announcement" ADD COLUMN IF NOT EXISTS "blockIds" INTEGER[] DEFAULT ARRAY[]::INTEGER[];

-- AlterTable
ALTER TABLE "FeeType" ADD COLUMN IF NOT EXISTS "category" "FeeCategory" NOT NULL DEFAULT 'DUES';

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "unitId" INTEGER;

-- AlterTable
ALTER TABLE "ServiceRequest" ADD COLUMN IF NOT EXISTS "assigneeId" INTEGER,
ADD COLUMN IF NOT EXISTS "costActual" INTEGER,
ADD COLUMN IF NOT EXISTS "costEstimate" INTEGER,
ADD COLUMN IF NOT EXISTS "location" TEXT,
ADD COLUMN IF NOT EXISTS "priority" "WorkPriority" NOT NULL DEFAULT 'NORMAL',
ADD COLUMN IF NOT EXISTS "scheduledFor" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "unitId" INTEGER,
ADD COLUMN IF NOT EXISTS "vendorId" INTEGER;

-- AlterTable
ALTER TABLE "VisitorPass" ADD COLUMN IF NOT EXISTS "company" TEXT,
ADD COLUMN IF NOT EXISTS "daysMask" INTEGER,
ADD COLUMN IF NOT EXISTS "kind" "PassKind" NOT NULL DEFAULT 'GUEST',
ADD COLUMN IF NOT EXISTS "onSite" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN IF NOT EXISTS "qrToken" TEXT,
ADD COLUMN IF NOT EXISTS "recurring" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN IF NOT EXISTS "revokeReason" TEXT,
ADD COLUMN IF NOT EXISTS "revokedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "revokedById" INTEGER,
ADD COLUMN IF NOT EXISTS "unitId" INTEGER,
ADD COLUMN IF NOT EXISTS "windowEnd" TEXT,
ADD COLUMN IF NOT EXISTS "windowStart" TEXT;

-- CreateTable
CREATE TABLE IF NOT EXISTS "Vendor" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "trade" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "notes" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Vendor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "WorkOrderEvent" (
    "id" SERIAL NOT NULL,
    "requestId" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "fromStatus" "RequestStatus",
    "toStatus" "RequestStatus",
    "note" TEXT,
    "actorId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkOrderEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "WorkOrderPhoto" (
    "id" SERIAL NOT NULL,
    "requestId" INTEGER NOT NULL,
    "originalName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "content" BYTEA NOT NULL,
    "uploadedById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkOrderPhoto_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "GateLog" (
    "id" SERIAL NOT NULL,
    "passId" INTEGER,
    "direction" "GateDirection" NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "guardId" INTEGER,
    "hostId" INTEGER,
    "visitorName" TEXT NOT NULL,
    "vehiclePlate" TEXT,
    "override" BOOLEAN NOT NULL DEFAULT false,
    "overrideReason" TEXT,
    "note" TEXT,

    CONSTRAINT "GateLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "Block" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "BlockKind" NOT NULL DEFAULT 'STREET',
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Block_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "Unit" (
    "id" SERIAL NOT NULL,
    "blockId" INTEGER NOT NULL,
    "label" TEXT NOT NULL,
    "unitType" TEXT,
    "notes" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Unit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "Occupancy" (
    "id" SERIAL NOT NULL,
    "unitId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "kind" "OccupancyType" NOT NULL,
    "residesHere" BOOLEAN NOT NULL DEFAULT true,
    "startDate" DATE NOT NULL,
    "endDate" DATE,
    "endReason" TEXT,
    "createdById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Occupancy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "UtilityReading" (
    "id" SERIAL NOT NULL,
    "unitId" INTEGER NOT NULL,
    "feeTypeId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "period" TEXT NOT NULL,
    "previousReading" DECIMAL(12,2) NOT NULL,
    "currentReading" DECIMAL(12,2) NOT NULL,
    "unitRate" INTEGER NOT NULL,
    "amount" INTEGER NOT NULL,
    "invoiceId" INTEGER,
    "createdById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UtilityReading_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "Amenity" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "location" TEXT,
    "openTime" TEXT NOT NULL DEFAULT '07:00',
    "closeTime" TEXT NOT NULL DEFAULT '22:00',
    "maxHours" INTEGER NOT NULL DEFAULT 4,
    "maxAdvanceDays" INTEGER NOT NULL DEFAULT 60,
    "fee" INTEGER NOT NULL DEFAULT 0,
    "deposit" INTEGER NOT NULL DEFAULT 0,
    "requiresApproval" BOOLEAN NOT NULL DEFAULT false,
    "capacity" INTEGER,
    "rules" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Amenity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "AmenityBooking" (
    "id" SERIAL NOT NULL,
    "amenityId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "unitId" INTEGER,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "status" "BookingStatus" NOT NULL DEFAULT 'PENDING',
    "guests" INTEGER,
    "purpose" TEXT,
    "fee" INTEGER NOT NULL DEFAULT 0,
    "deposit" INTEGER NOT NULL DEFAULT 0,
    "depositStatus" "DepositStatus" NOT NULL DEFAULT 'NONE',
    "invoiceId" INTEGER,
    "decidedById" INTEGER,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AmenityBooking_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "Incident" (
    "id" SERIAL NOT NULL,
    "reportedById" INTEGER,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "location" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "severity" "Severity" NOT NULL DEFAULT 'MEDIUM',
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" "IncidentStatus" NOT NULL DEFAULT 'OPEN',
    "unitId" INTEGER,
    "resolution" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Incident_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "IncidentNote" (
    "id" SERIAL NOT NULL,
    "incidentId" INTEGER NOT NULL,
    "authorId" INTEGER,
    "note" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IncidentNote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "ShiftHandover" (
    "id" SERIAL NOT NULL,
    "guardId" INTEGER,
    "shiftStart" TIMESTAMP(3) NOT NULL,
    "shiftEnd" TIMESTAMP(3) NOT NULL,
    "summary" TEXT NOT NULL,
    "outstanding" TEXT,
    "acknowledgedById" INTEGER,
    "acknowledgedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShiftHandover_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "EmergencyContact" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "altPhone" TEXT,
    "notes" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmergencyContact_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "WorkOrderEvent_requestId_createdAt_idx" ON "WorkOrderEvent"("requestId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "WorkOrderPhoto_requestId_idx" ON "WorkOrderPhoto"("requestId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "GateLog_at_idx" ON "GateLog"("at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "GateLog_passId_idx" ON "GateLog"("passId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "Block_name_key" ON "Block"("name");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "Unit_blockId_label_key" ON "Unit"("blockId", "label");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Occupancy_userId_idx" ON "Occupancy"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Occupancy_unitId_idx" ON "Occupancy"("unitId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "UtilityReading_invoiceId_key" ON "UtilityReading"("invoiceId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "UtilityReading_unitId_feeTypeId_period_key" ON "UtilityReading"("unitId", "feeTypeId", "period");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "Amenity_name_key" ON "Amenity"("name");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "AmenityBooking_invoiceId_key" ON "AmenityBooking"("invoiceId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AmenityBooking_amenityId_startsAt_idx" ON "AmenityBooking"("amenityId", "startsAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AmenityBooking_userId_idx" ON "AmenityBooking"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Incident_status_occurredAt_idx" ON "Incident"("status", "occurredAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "IncidentNote_incidentId_idx" ON "IncidentNote"("incidentId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ShiftHandover_createdAt_idx" ON "ShiftHandover"("createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ServiceRequest_unitId_idx" ON "ServiceRequest"("unitId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "VisitorPass_qrToken_key" ON "VisitorPass"("qrToken");

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "WorkOrderEvent" ADD CONSTRAINT "WorkOrderEvent_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "ServiceRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "WorkOrderEvent" ADD CONSTRAINT "WorkOrderEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "WorkOrderPhoto" ADD CONSTRAINT "WorkOrderPhoto_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "ServiceRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "VisitorPass" ADD CONSTRAINT "VisitorPass_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "GateLog" ADD CONSTRAINT "GateLog_passId_fkey" FOREIGN KEY ("passId") REFERENCES "VisitorPass"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "GateLog" ADD CONSTRAINT "GateLog_guardId_fkey" FOREIGN KEY ("guardId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "GateLog" ADD CONSTRAINT "GateLog_hostId_fkey" FOREIGN KEY ("hostId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "Unit" ADD CONSTRAINT "Unit_blockId_fkey" FOREIGN KEY ("blockId") REFERENCES "Block"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "Occupancy" ADD CONSTRAINT "Occupancy_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "Occupancy" ADD CONSTRAINT "Occupancy_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "UtilityReading" ADD CONSTRAINT "UtilityReading_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "UtilityReading" ADD CONSTRAINT "UtilityReading_feeTypeId_fkey" FOREIGN KEY ("feeTypeId") REFERENCES "FeeType"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "UtilityReading" ADD CONSTRAINT "UtilityReading_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "UtilityReading" ADD CONSTRAINT "UtilityReading_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "AmenityBooking" ADD CONSTRAINT "AmenityBooking_amenityId_fkey" FOREIGN KEY ("amenityId") REFERENCES "Amenity"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "AmenityBooking" ADD CONSTRAINT "AmenityBooking_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "AmenityBooking" ADD CONSTRAINT "AmenityBooking_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "AmenityBooking" ADD CONSTRAINT "AmenityBooking_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "Incident" ADD CONSTRAINT "Incident_reportedById_fkey" FOREIGN KEY ("reportedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "Incident" ADD CONSTRAINT "Incident_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "IncidentNote" ADD CONSTRAINT "IncidentNote_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "IncidentNote" ADD CONSTRAINT "IncidentNote_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "ShiftHandover" ADD CONSTRAINT "ShiftHandover_guardId_fkey" FOREIGN KEY ("guardId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "ShiftHandover" ADD CONSTRAINT "ShiftHandover_acknowledgedById_fkey" FOREIGN KEY ("acknowledgedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ---- Hand-written: integrity rules Prisma cannot express ------------------------

-- Amounts and readings are never negative; a booking ends after it starts.
DO $$ BEGIN ALTER TABLE "UtilityReading" ADD CONSTRAINT "UtilityReading_readings_check" CHECK ("currentReading" >= "previousReading" AND "previousReading" >= 0 AND "unitRate" >= 0 AND "amount" >= 0); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "AmenityBooking" ADD CONSTRAINT "AmenityBooking_range_check" CHECK ("endsAt" > "startsAt" AND "fee" >= 0 AND "deposit" >= 0); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_cost_check" CHECK (COALESCE("costEstimate", 0) >= 0 AND COALESCE("costActual", 0) >= 0); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- One open occupancy per unit and member (history rows have an endDate).
CREATE UNIQUE INDEX IF NOT EXISTS "Occupancy_open_key" ON "Occupancy"("unitId", "userId") WHERE "endDate" IS NULL;

-- No two live bookings of one amenity may overlap, whoever writes them.
CREATE EXTENSION IF NOT EXISTS btree_gist;
DO $$ BEGIN
  ALTER TABLE "AmenityBooking" ADD CONSTRAINT "AmenityBooking_no_overlap"
    EXCLUDE USING gist ("amenityId" WITH =, tsrange("startsAt", "endsAt", '[)') WITH &&)
    WHERE ("status" IN ('PENDING', 'APPROVED'));
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL; END $$;

-- Append-only tables. Updates may only blank the listed foreign keys (their
-- user or parent was deleted); deletes are refused.
CREATE OR REPLACE FUNCTION lwe_append_only() RETURNS trigger AS $f$
DECLARE o jsonb; n jsonb; k text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Rows in % cannot be deleted', TG_TABLE_NAME USING ERRCODE = 'check_violation';
  END IF;
  o := to_jsonb(OLD); n := to_jsonb(NEW);
  IF TG_NARGS > 0 THEN
    FOREACH k IN ARRAY TG_ARGV LOOP
      IF n -> k = 'null'::jsonb THEN o := o - k; n := n - k; END IF;
    END LOOP;
  END IF;
  IF o IS DISTINCT FROM n THEN
    RAISE EXCEPTION 'Rows in % cannot be changed', TG_TABLE_NAME USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $f$ LANGUAGE plpgsql;

-- Children of a deleted parent may go with it (ON DELETE CASCADE), nothing else.
CREATE OR REPLACE FUNCTION lwe_delete_with_parent() RETURNS trigger AS $f$
DECLARE still boolean;
BEGIN
  EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I WHERE id = $1)', TG_ARGV[0]) INTO still USING (to_jsonb(OLD) ->> TG_ARGV[1])::int;
  IF still THEN
    RAISE EXCEPTION 'Rows in % cannot be deleted', TG_TABLE_NAME USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END $f$ LANGUAGE plpgsql;

-- A handover may be acknowledged once; nothing else changes.
CREATE OR REPLACE FUNCTION lwe_handover_guard() RETURNS trigger AS $f$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Shift handovers cannot be deleted' USING ERRCODE = 'check_violation';
  END IF;
  IF (to_jsonb(OLD) - 'acknowledgedById' - 'acknowledgedAt' - 'guardId') IS DISTINCT FROM (to_jsonb(NEW) - 'acknowledgedById' - 'acknowledgedAt' - 'guardId')
     OR (NEW."guardId" IS DISTINCT FROM OLD."guardId" AND NEW."guardId" IS NOT NULL)
     OR (OLD."acknowledgedAt" IS NOT NULL AND NEW."acknowledgedAt" IS DISTINCT FROM OLD."acknowledgedAt") THEN
    RAISE EXCEPTION 'A shift handover cannot be changed, only acknowledged once' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $f$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "AuditLog_append_only" ON "AuditLog";
CREATE TRIGGER "AuditLog_append_only" BEFORE UPDATE OR DELETE ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION lwe_append_only('actorId');
DROP TRIGGER IF EXISTS "GateLog_append_only" ON "GateLog";
CREATE TRIGGER "GateLog_append_only" BEFORE UPDATE OR DELETE ON "GateLog" FOR EACH ROW EXECUTE FUNCTION lwe_append_only('passId', 'guardId', 'hostId');
DROP TRIGGER IF EXISTS "WorkOrderEvent_no_update" ON "WorkOrderEvent";
CREATE TRIGGER "WorkOrderEvent_no_update" BEFORE UPDATE ON "WorkOrderEvent" FOR EACH ROW EXECUTE FUNCTION lwe_append_only('actorId');
DROP TRIGGER IF EXISTS "WorkOrderEvent_no_delete" ON "WorkOrderEvent";
CREATE TRIGGER "WorkOrderEvent_no_delete" BEFORE DELETE ON "WorkOrderEvent" FOR EACH ROW EXECUTE FUNCTION lwe_delete_with_parent('ServiceRequest', 'requestId');
DROP TRIGGER IF EXISTS "IncidentNote_no_update" ON "IncidentNote";
CREATE TRIGGER "IncidentNote_no_update" BEFORE UPDATE ON "IncidentNote" FOR EACH ROW EXECUTE FUNCTION lwe_append_only('authorId');
DROP TRIGGER IF EXISTS "IncidentNote_no_delete" ON "IncidentNote";
CREATE TRIGGER "IncidentNote_no_delete" BEFORE DELETE ON "IncidentNote" FOR EACH ROW EXECUTE FUNCTION lwe_delete_with_parent('Incident', 'incidentId');
DROP TRIGGER IF EXISTS "ShiftHandover_guard" ON "ShiftHandover";
CREATE TRIGGER "ShiftHandover_guard" BEFORE UPDATE OR DELETE ON "ShiftHandover" FOR EACH ROW EXECUTE FUNCTION lwe_handover_guard();

-- ---- Backfill: courts/streets, units and occupancy from members' plot and street ----
-- Re-runnable: each insert skips what is already there. Nothing is removed and
-- the members' own plot/street fields are left as they are.
INSERT INTO "Block" ("name", "kind")
SELECT DISTINCT COALESCE(NULLIF(btrim("street"), ''), 'Unassigned'), 'STREET'::"BlockKind"
FROM "User" WHERE "role" = 'RESIDENT' AND NULLIF(btrim("plotNumber"), '') IS NOT NULL
ON CONFLICT ("name") DO NOTHING;

INSERT INTO "Unit" ("blockId", "label", "updatedAt")
SELECT DISTINCT b."id", btrim(u."plotNumber"), CURRENT_TIMESTAMP
FROM "User" u JOIN "Block" b ON b."name" = COALESCE(NULLIF(btrim(u."street"), ''), 'Unassigned')
WHERE u."role" = 'RESIDENT' AND NULLIF(btrim(u."plotNumber"), '') IS NOT NULL
ON CONFLICT ("blockId", "label") DO NOTHING;

INSERT INTO "Occupancy" ("unitId", "userId", "kind", "residesHere", "startDate", "endDate", "endReason")
SELECT un."id", u."id", u."occupancyType", true, COALESCE(u."moveInDate", u."createdAt"::date),
       CASE WHEN u."isActive" THEN NULL ELSE u."updatedAt"::date END,
       CASE WHEN u."isActive" THEN NULL ELSE 'Member deactivated' END
FROM "User" u
JOIN "Block" b ON b."name" = COALESCE(NULLIF(btrim(u."street"), ''), 'Unassigned')
JOIN "Unit" un ON un."blockId" = b."id" AND un."label" = btrim(u."plotNumber")
WHERE u."role" = 'RESIDENT' AND NULLIF(btrim(u."plotNumber"), '') IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "Occupancy" o WHERE o."unitId" = un."id" AND o."userId" = u."id");
