import { queueFiles } from './drop-queue.js';

// The uploader is the side panel, so it stays open while the person drags files from their desktop. A popup cannot:
// it closes the moment another window gets focus.
let windowId = null;
chrome.windows?.getCurrent?.().then(win => { windowId = win.id; }, () => {});

function openTab() {
  return chrome.tabs.create({ url: chrome.runtime.getURL('upload.html') });
}

// Called straight from a click: Chrome opens a side panel only for a user gesture, so nothing is awaited first.
export function openUploader() {
  const opening = windowId !== null && chrome.sidePanel?.open ? chrome.sidePanel.open({ windowId }) : Promise.reject(new Error('no side panel'));
  return opening.catch(openTab).finally(() => window.close());
}

async function panelOpen() {
  const contexts = await chrome.runtime.getContexts?.({ contextTypes: ['SIDE_PANEL'] }).catch(() => []);
  return Array.isArray(contexts) && contexts.length > 0;
}

// A drop is not a user gesture, so it cannot open the side panel. The files wait in the queue and an open panel takes
// them, otherwise the uploader opens in a tab.
export async function uploadDropped(files) {
  const list = [...files].filter(file => file instanceof File && file.size >= 0);
  if (!list.length) return false;
  await queueFiles(list);
  const open = await panelOpen();
  await chrome.storage.local.set({ dropQueued: Date.now() });
  if (!open) await openTab();
  window.close();
  return true;
}
