// Help text shared by the create and edit dialogs wherever a file can be imported into a subflow.

/** How an imported file stays current. */
export const IMPORT_REFRESH =
  'The copy is refreshed from the file when the project opens and when you press Refresh, removals included, so edits to the copied nodes here are replaced. The other file is not changed.';

export const IMPORT_HELP = `A copy of the other file's content, kept in this project. ${IMPORT_REFRESH}`;
