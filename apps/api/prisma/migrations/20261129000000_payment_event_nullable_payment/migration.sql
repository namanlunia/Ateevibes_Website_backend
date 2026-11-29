-- Allow PaymentEvent records even when a payment row is not yet created or unmatched
ALTER TABLE "PaymentEvent" ALTER COLUMN "paymentId" DROP NOT NULL;
