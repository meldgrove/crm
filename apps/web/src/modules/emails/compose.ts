/**
 * One-to-one email for other modules (contact pages, organization pages):
 *
 *   const compose = useComposeEmail();
 *   <Button onClick={() => compose.open({ to: [{ contactId, email, name }] })}>Send email</Button>
 *   {compose.dialog}
 */
export {
  ComposeEmailDialog,
  useComposeEmail,
  useMergeFieldOptions,
  type ComposeEmailOptions,
  type ComposeRecipient,
} from "./components/compose-email-dialog";
