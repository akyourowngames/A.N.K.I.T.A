/**
 * Tools that need a real workspace folder. Without one they are neither
 * advertised nor executable: a folderless chat may talk, plan and use memory,
 * but it must never silently read, write or run commands in a scratch folder.
 */
export const NEEDS_WORKSPACE =
  'No folder is selected for this chat. Choose a folder in the chat header before Ankita reads, writes or runs commands.';

export const WORKSPACE_TOOLS = new Set([
  'read_file', 'list_dir', 'search_files', 'glob',
  'write_file', 'edit_file', 'edit_lines', 'apply_patch',
  'create_dir', 'move_file', 'delete_file',
  'run_command', 'git',
  'delegate_task',
]);
