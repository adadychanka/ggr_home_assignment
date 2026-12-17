-- DECISIONS.md #15, #19: least-privilege grants for tournament_app.
-- score_entries is append-only (SELECT, INSERT only — no UPDATE or DELETE).
GRANT SELECT, INSERT, UPDATE ON TABLE "public"."bets" TO "tournament_app";
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "public"."score_entries" TO "tournament_app";
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "public"."player_scores" TO "tournament_app";
