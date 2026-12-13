export const IPC_SENDER_DENIED = 'Desktop IPC is restricted to the application windows';

/**
 * The desktop bridge is only for our own windows: the main window or the
 * island, and only from their top frame (an embedded frame is not the app).
 */
export function assertOwnSender(event, { main = null, island = null } = {}) {
  const fromMain = Boolean(main) && event.sender === main.webContents;
  const fromIsland = Boolean(island) && event.sender === island.webContents;
  if ((!fromMain && !fromIsland) || event.senderFrame !== event.sender.mainFrame) throw new Error(IPC_SENDER_DENIED);
  return { fromMain, fromIsland };
}
