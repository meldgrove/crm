import type { AnyRoute } from "@tanstack/react-router";
import { registerRelatedSection } from "@/components/records/related-sections";
import { meetingsRoute } from "./meetings-list-page";
import { editMeetingRoute, newMeetingRoute } from "./meeting-form";
import { meetingRoute } from "./meeting-page";
import { RelatedMeetingsSection } from "./related-meetings";

registerRelatedSection({
  id: "meetings.related",
  entityTypes: ["contact", "organization", "deal"],
  order: 40,
  component: RelatedMeetingsSection,
});

/** Routes of the meetings module (children of the signed-in app route). */
export const routes: AnyRoute[] = [meetingsRoute, newMeetingRoute, meetingRoute, editMeetingRoute];
