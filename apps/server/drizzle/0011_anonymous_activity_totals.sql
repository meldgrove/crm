CREATE TABLE "anonymous_activity_totals" (
	"year" integer NOT NULL,
	"kind" text NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "anonymous_activity_totals_year_kind_pk" PRIMARY KEY("year","kind")
);
