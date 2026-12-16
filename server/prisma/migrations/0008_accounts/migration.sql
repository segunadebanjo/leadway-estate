-- CreateEnum
CREATE TYPE "AccountType" AS ENUM ('ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE');

-- CreateEnum
CREATE TYPE "JournalStatus" AS ENUM ('DRAFT', 'POSTED');

-- AlterTable
ALTER TABLE "AmenityBooking" ADD COLUMN     "depositSettledAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Expense" ADD COLUMN     "accountId" INTEGER,
ADD COLUMN     "paidFromId" INTEGER,
ADD COLUMN     "receiptContent" BYTEA,
ADD COLUMN     "receiptMime" TEXT,
ADD COLUMN     "receiptName" TEXT,
ADD COLUMN     "voidReason" TEXT,
ADD COLUMN     "voidedAt" TIMESTAMP(3),
ADD COLUMN     "voidedById" INTEGER,
ADD COLUMN     "workOrderId" INTEGER;

-- AlterTable
ALTER TABLE "OnlinePayment" ADD COLUMN     "fee" INTEGER;

-- CreateTable
CREATE TABLE "Account" (
    "id" SERIAL NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "AccountType" NOT NULL,
    "key" TEXT,
    "isBank" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Journal" (
    "id" SERIAL NOT NULL,
    "journalNo" TEXT,
    "date" DATE NOT NULL,
    "memo" TEXT NOT NULL,
    "status" "JournalStatus" NOT NULL DEFAULT 'DRAFT',
    "kind" TEXT NOT NULL,
    "sourceType" TEXT,
    "sourceId" TEXT,
    "fingerprint" TEXT,
    "liveKey" TEXT,
    "reversalOfId" INTEGER,
    "createdById" INTEGER,
    "postedById" INTEGER,
    "postedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Journal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JournalLine" (
    "id" SERIAL NOT NULL,
    "journalId" INTEGER NOT NULL,
    "accountId" INTEGER NOT NULL,
    "debit" INTEGER NOT NULL DEFAULT 0,
    "credit" INTEGER NOT NULL DEFAULT 0,
    "memo" TEXT,

    CONSTRAINT "JournalLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountingPeriod" (
    "id" SERIAL NOT NULL,
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "closedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedById" INTEGER,

    CONSTRAINT "AccountingPeriod_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Account_code_key" ON "Account"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Account_key_key" ON "Account"("key");

-- CreateIndex
CREATE UNIQUE INDEX "Journal_journalNo_key" ON "Journal"("journalNo");

-- CreateIndex
CREATE UNIQUE INDEX "Journal_liveKey_key" ON "Journal"("liveKey");

-- CreateIndex
CREATE UNIQUE INDEX "Journal_reversalOfId_key" ON "Journal"("reversalOfId");

-- CreateIndex
CREATE INDEX "Journal_date_idx" ON "Journal"("date");

-- CreateIndex
CREATE INDEX "Journal_sourceType_sourceId_idx" ON "Journal"("sourceType", "sourceId");

-- CreateIndex
CREATE INDEX "JournalLine_accountId_idx" ON "JournalLine"("accountId");

-- CreateIndex
CREATE INDEX "JournalLine_journalId_idx" ON "JournalLine"("journalId");

-- CreateIndex
CREATE UNIQUE INDEX "AccountingPeriod_year_month_key" ON "AccountingPeriod"("year", "month");

-- CreateIndex
CREATE UNIQUE INDEX "Expense_workOrderId_key" ON "Expense"("workOrderId");

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_paidFromId_fkey" FOREIGN KEY ("paidFromId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Journal" ADD CONSTRAINT "Journal_reversalOfId_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "Journal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_journalId_fkey" FOREIGN KEY ("journalId") REFERENCES "Journal"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Starting chart of accounts (same list as src/services/accounts/chartData.js).
INSERT INTO "Account" ("code", "name", "type", "key", "isBank", "description", "updatedAt") VALUES
  ('1000', 'Main bank account', 'ASSET'::"AccountType", 'bank_main', true, NULL, CURRENT_TIMESTAMP),
  ('1010', 'Petty cash', 'ASSET'::"AccountType", 'cash', true, NULL, CURRENT_TIMESTAMP),
  ('1020', 'Paystack balance', 'ASSET'::"AccountType", 'paystack', true, 'Online payments received but not yet paid out to the bank', CURRENT_TIMESTAMP),
  ('1100', 'Members'' accounts', 'ASSET'::"AccountType", 'members', false, 'What members owe, less advance payments they have made', CURRENT_TIMESTAMP),
  ('1500', 'Equipment and fixed assets', 'ASSET'::"AccountType", 'fixed_assets', false, NULL, CURRENT_TIMESTAMP),
  ('2000', 'Suppliers owed', 'LIABILITY'::"AccountType", 'suppliers', false, NULL, CURRENT_TIMESTAMP),
  ('2100', 'Amenity deposits held', 'LIABILITY'::"AccountType", 'deposits', false, 'Booking deposits to be refunded or forfeited', CURRENT_TIMESTAMP),
  ('2200', 'Accruals', 'LIABILITY'::"AccountType", 'accruals', false, NULL, CURRENT_TIMESTAMP),
  ('3000', 'Accumulated fund', 'EQUITY'::"AccountType", 'fund', false, 'The association''s surplus built up over the years', CURRENT_TIMESTAMP),
  ('4000', 'Estate dues', 'INCOME'::"AccountType", 'income_DUES', false, NULL, CURRENT_TIMESTAMP),
  ('4010', 'Security levy', 'INCOME'::"AccountType", 'income_SECURITY', false, NULL, CURRENT_TIMESTAMP),
  ('4020', 'Waste levy', 'INCOME'::"AccountType", 'income_WASTE', false, NULL, CURRENT_TIMESTAMP),
  ('4030', 'Water charges', 'INCOME'::"AccountType", 'income_WATER', false, NULL, CURRENT_TIMESTAMP),
  ('4040', 'Power charges', 'INCOME'::"AccountType", 'income_POWER', false, NULL, CURRENT_TIMESTAMP),
  ('4050', 'Amenity fees', 'INCOME'::"AccountType", 'income_AMENITY', false, NULL, CURRENT_TIMESTAMP),
  ('4090', 'Other charges', 'INCOME'::"AccountType", 'income_OTHER', false, NULL, CURRENT_TIMESTAMP),
  ('4100', 'Forfeited deposits', 'INCOME'::"AccountType", 'forfeits', false, NULL, CURRENT_TIMESTAMP),
  ('4200', 'Interest and other income', 'INCOME'::"AccountType", 'other_income', false, NULL, CURRENT_TIMESTAMP),
  ('5000', 'Security', 'EXPENSE'::"AccountType", 'exp_security', false, NULL, CURRENT_TIMESTAMP),
  ('5010', 'Electricity / Diesel', 'EXPENSE'::"AccountType", 'exp_power', false, NULL, CURRENT_TIMESTAMP),
  ('5020', 'Water', 'EXPENSE'::"AccountType", 'exp_water', false, NULL, CURRENT_TIMESTAMP),
  ('5030', 'Waste Disposal', 'EXPENSE'::"AccountType", 'exp_waste', false, NULL, CURRENT_TIMESTAMP),
  ('5040', 'Repairs & Maintenance', 'EXPENSE'::"AccountType", 'exp_repairs', false, NULL, CURRENT_TIMESTAMP),
  ('5050', 'Roads & Drainage', 'EXPENSE'::"AccountType", 'exp_roads', false, NULL, CURRENT_TIMESTAMP),
  ('5060', 'Salaries & Wages', 'EXPENSE'::"AccountType", 'exp_salaries', false, NULL, CURRENT_TIMESTAMP),
  ('5070', 'Administration', 'EXPENSE'::"AccountType", 'exp_admin', false, NULL, CURRENT_TIMESTAMP),
  ('5080', 'Bank Charges', 'EXPENSE'::"AccountType", 'bank_charges', false, NULL, CURRENT_TIMESTAMP),
  ('5090', 'Events', 'EXPENSE'::"AccountType", 'exp_events', false, NULL, CURRENT_TIMESTAMP),
  ('5190', 'Other', 'EXPENSE'::"AccountType", 'exp_other', false, NULL, CURRENT_TIMESTAMP),
  ('5200', 'Concessions and write-offs', 'EXPENSE'::"AccountType", 'concessions', false, 'Credit given to members (goodwill, waivers)', CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;

-- Old expenses: charge each to the account with its category's name, paid from the main bank.
UPDATE "Expense" e SET "accountId" = a."id"
FROM "Account" a WHERE a."type" = 'EXPENSE' AND a."name" = e."category" AND e."accountId" IS NULL;
UPDATE "Expense" e SET "accountId" = (SELECT "id" FROM "Account" WHERE "key" = 'exp_other') WHERE e."accountId" IS NULL;
UPDATE "Expense" e SET "paidFromId" = (SELECT "id" FROM "Account" WHERE "key" = 'bank_main') WHERE e."paidFromId" IS NULL;

-- Deposits already refunded or forfeited: date them when the booking was decided or cancelled.
UPDATE "AmenityBooking" SET "depositSettledAt" = COALESCE("cancelledAt", "decidedAt", "createdAt")
WHERE "depositStatus" IN ('REFUNDED', 'FORFEITED') AND "depositSettledAt" IS NULL;

-- A journal line is a whole debit or a whole credit, never negative.
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_one_side" CHECK ("debit" >= 0 AND "credit" >= 0 AND ("debit" = 0) <> ("credit" = 0));

-- Posted journals are permanent. A posted journal may only lose its liveKey (when a
-- reversal replaces it); its lines can't be added to, changed or removed; and it can
-- only be posted if it balances.
CREATE OR REPLACE FUNCTION journal_guard() RETURNS trigger AS $$
DECLARE d BIGINT; c BIGINT; n INT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" = 'POSTED' THEN RAISE EXCEPTION 'A posted journal cannot be deleted; reverse it instead'; END IF;
    RETURN OLD;
  END IF;
  IF OLD."status" = 'POSTED' THEN
    IF NEW."status" <> OLD."status" OR NEW."date" <> OLD."date" OR NEW."memo" <> OLD."memo" OR NEW."kind" <> OLD."kind"
      OR NEW."journalNo" IS DISTINCT FROM OLD."journalNo" OR NEW."sourceType" IS DISTINCT FROM OLD."sourceType"
      OR NEW."sourceId" IS DISTINCT FROM OLD."sourceId" OR NEW."fingerprint" IS DISTINCT FROM OLD."fingerprint"
      OR NEW."reversalOfId" IS DISTINCT FROM OLD."reversalOfId" OR NEW."postedAt" IS DISTINCT FROM OLD."postedAt"
      OR NEW."postedById" IS DISTINCT FROM OLD."postedById"
      OR (NEW."liveKey" IS NOT NULL AND NEW."liveKey" IS DISTINCT FROM OLD."liveKey") THEN
      RAISE EXCEPTION 'A posted journal cannot be changed; reverse it instead';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."status" = 'POSTED' THEN
    SELECT COALESCE(SUM("debit"), 0), COALESCE(SUM("credit"), 0), COUNT(*) INTO d, c, n FROM "JournalLine" WHERE "journalId" = NEW."id";
    IF n < 2 OR d <> c OR d = 0 THEN RAISE EXCEPTION 'Journal % does not balance (debits %, credits %)', NEW."id", d, c; END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER journal_guard BEFORE UPDATE OR DELETE ON "Journal" FOR EACH ROW EXECUTE FUNCTION journal_guard();

CREATE OR REPLACE FUNCTION journal_line_guard() RETURNS trigger AS $$
DECLARE s "JournalStatus";
BEGIN
  SELECT "status" INTO s FROM "Journal" WHERE "id" = COALESCE(NEW."journalId", OLD."journalId");
  IF s = 'POSTED' THEN RAISE EXCEPTION 'The lines of a posted journal cannot be changed'; END IF;
  IF TG_OP = 'UPDATE' AND OLD."journalId" <> NEW."journalId" THEN
    SELECT "status" INTO s FROM "Journal" WHERE "id" = OLD."journalId";
    IF s = 'POSTED' THEN RAISE EXCEPTION 'The lines of a posted journal cannot be changed'; END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER journal_line_guard BEFORE INSERT OR UPDATE OR DELETE ON "JournalLine" FOR EACH ROW EXECUTE FUNCTION journal_line_guard();
