import type { ComponentType } from "react";
import type { RecordType } from "@crm/shared/entities";

export type RelatedSectionProps = {
  entityType: RecordType;
  entityId: string;
  /** The person may change the record (write access and a role above viewer). */
  canWrite: boolean;
};

export type RelatedSection = {
  /** Unique id, e.g. `deals.contact-deals`. */
  id: string;
  /** Record types whose detail page shows the section. */
  entityTypes: RecordType[];
  /** Lower first. Default 100. */
  order?: number;
  component: ComponentType<RelatedSectionProps>;
};

const sections: RelatedSection[] = [];

/**
 * Adds a section to record detail pages, e.g. a contact's deals. Call it at module load (in the module's routes file):
 *
 *   registerRelatedSection({ id: "deals.contact", entityTypes: ["contact"], component: lazyPart(() => import("./contact-deals"), "ContactDeals") });
 */
export function registerRelatedSection(section: RelatedSection) {
  const index = sections.findIndex((existing) => existing.id === section.id);
  if (index >= 0) sections.splice(index, 1, section);
  else sections.push(section);
}

export function relatedSectionsFor(entityType: RecordType): RelatedSection[] {
  return sections
    .filter((section) => section.entityTypes.includes(entityType))
    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
}

/** Renders the sections other modules registered for this record type. */
export function RelatedSections(props: RelatedSectionProps) {
  return (
    <>
      {relatedSectionsFor(props.entityType).map(({ id, component: Section }) => (
        <Section key={id} {...props} />
      ))}
    </>
  );
}
