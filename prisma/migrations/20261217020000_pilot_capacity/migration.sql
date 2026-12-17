-- A Pilot-only operator ceiling. Shipping the code does not raise concurrency.
ALTER TABLE "PilotAriveControl" ADD COLUMN "capacityLevel" integer NOT NULL DEFAULT 0
  CONSTRAINT "PilotAriveControl_capacity_range" CHECK ("capacityLevel" BETWEEN 0 AND 3);
