-- One-off events („Balkan Fitness Dance" with a guest instructor): each gets
-- its own hidden practice and, when needed, a hidden guest trainer.
ALTER TABLE "Practice" ADD COLUMN "isCustomEvent" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Trainer" ADD COLUMN "isGuest" BOOLEAN NOT NULL DEFAULT false;
