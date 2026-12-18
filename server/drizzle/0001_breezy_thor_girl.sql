CREATE TABLE "cancellation_checklist_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"subscription_id" uuid NOT NULL,
	"cycle_date" date NOT NULL,
	"task_key" text NOT NULL,
	"status" text NOT NULL,
	"note" text,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cancellation_checklist_items" ADD CONSTRAINT "cancellation_checklist_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cancellation_checklist_items" ADD CONSTRAINT "cancellation_checklist_items_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cancellation_checklist_items" ADD CONSTRAINT "cancellation_checklist_items_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cancellation_items_sub_cycle_task_idx" ON "cancellation_checklist_items" USING btree ("subscription_id","cycle_date","task_key");--> statement-breakpoint
CREATE INDEX "cancellation_items_org_cycle_idx" ON "cancellation_checklist_items" USING btree ("organization_id","cycle_date");