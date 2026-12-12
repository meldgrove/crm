import { defineMessages } from "@/i18n";

export const messages = defineMessages({
  en: {
    notifications: "Notifications",
    bellUnread: "Notifications, {count} unread",
    markAllRead: "Mark all as read",
    markRead: "Mark as read",
    unread: "Unread",
    empty: "You're all caught up",
    emptyText: "Notifications about records assigned to you, form responses and mailings appear here.",
    loadMore: "Load more",
    type_owner_assigned: "Assigned to you",
    type_follow_up_due: "Follow-up due",
    type_form_submission: "New form response",
    type_mailing_sent: "Mailing sent",
    type_mailing_failed: "Mailing failed",
  },
  de: {
    notifications: "Benachrichtigungen",
    bellUnread: "Benachrichtigungen, {count} ungelesen",
    markAllRead: "Alle als gelesen markieren",
    markRead: "Als gelesen markieren",
    unread: "Ungelesen",
    empty: "Du bist auf dem neuesten Stand",
    emptyText:
      "Hier erscheinen Benachrichtigungen zu Datensätzen, die dir zugewiesen werden, zu Formularantworten und Mailings.",
    loadMore: "Mehr laden",
    type_owner_assigned: "Dir zugewiesen",
    type_follow_up_due: "Wiedervorlage fällig",
    type_form_submission: "Neue Formularantwort",
    type_mailing_sent: "Mailing versendet",
    type_mailing_failed: "Mailing fehlgeschlagen",
  },
});
