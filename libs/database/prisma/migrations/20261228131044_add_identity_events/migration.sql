-- CreateTable
CREATE TABLE "IdentityEvent" (
    "id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "handledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdentityEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "IdentityEvent_handledAt_idx" ON "IdentityEvent"("handledAt");

