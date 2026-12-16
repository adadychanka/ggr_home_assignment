CREATE TABLE "bets" (
	"bet_id" text PRIMARY KEY NOT NULL,
	"player_id" text,
	"currency" text,
	"stake" numeric,
	"win_amount" numeric,
	"rate" numeric,
	"points" numeric DEFAULT '0' NOT NULL,
	"settled_at" timestamp with time zone,
	"rolled_back_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bets_points_check" CHECK ("bets"."points" >= 0),
	CONSTRAINT "bets_rate_check" CHECK ("bets"."rate" > 0),
	CONSTRAINT "bets_state_check" CHECK ("bets"."settled_at" IS NOT NULL OR "bets"."rolled_back_at" IS NOT NULL),
	CONSTRAINT "bets_settlement_fields_check" CHECK (num_nulls("bets"."player_id", "bets"."currency", "bets"."stake", "bets"."win_amount", "bets"."rate", "bets"."settled_at") IN (0, 6))
);
--> statement-breakpoint
CREATE TABLE "player_scores" (
	"player_id" text PRIMARY KEY NOT NULL,
	"points" numeric NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "player_scores_points_check" CHECK ("player_scores"."points" >= 0)
);
--> statement-breakpoint
CREATE TABLE "score_entries" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "score_entries_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"bet_id" text NOT NULL,
	"player_id" text NOT NULL,
	"kind" text NOT NULL,
	"points" numeric NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "score_entries_bet_id_kind_key" UNIQUE("bet_id","kind"),
	CONSTRAINT "score_entries_kind_check" CHECK ("score_entries"."kind" IN ('settle', 'rollback')),
	CONSTRAINT "score_entries_points_sign_check" CHECK (("score_entries"."kind" = 'settle' AND "score_entries"."points" > 0) OR ("score_entries"."kind" = 'rollback' AND "score_entries"."points" < 0))
);
--> statement-breakpoint
ALTER TABLE "score_entries" ADD CONSTRAINT "score_entries_bet_id_bets_bet_id_fk" FOREIGN KEY ("bet_id") REFERENCES "public"."bets"("bet_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "player_scores_ranking_idx" ON "player_scores" USING btree ("points" DESC NULLS FIRST,"updated_at","player_id") WHERE "player_scores"."points" > 0;