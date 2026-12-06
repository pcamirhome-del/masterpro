import Dexie, { type Table } from 'dexie';
import { ProjectRecord } from '../types/editor';

interface FallbackMediaBlob {
  opfsFileName: string;
  blob: Blob;
}

class QasCutDatabase extends Dexie {
  projects!: Table<ProjectRecord, string>;
  fallbackMedia!: Table<FallbackMediaBlob, string>;

  constructor() {
    super('QasCutLocalDB');
    this.version(1).stores({
      projects: 'id, name, updatedAt, createdAt',
      fallbackMedia: 'opfsFileName',
    });
  }
}

export const db = new QasCutDatabase();

const SYNC_CHANNEL_NAME = 'qascut-local-sync';

export function broadcastProjectSync(type: 'PROJECT_UPDATED' | 'PROJECT_DELETED', projectId: string): void {
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(SYNC_CHANNEL_NAME);
      ch.postMessage({ type, projectId, timestamp: Date.now() });
      ch.close();
    }
  } catch {
    // Ignore if BroadcastChannel is unavailable
  }
}

export function subscribeProjectSync(
  onMessage: (payload: { type: string; projectId: string; timestamp: number }) => void
): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => undefined;
  const ch = new BroadcastChannel(SYNC_CHANNEL_NAME);
  const handler = (ev: MessageEvent) => {
    if (ev.data) onMessage(ev.data);
  };
  ch.addEventListener('message', handler);
  return () => {
    ch.removeEventListener('message', handler);
    ch.close();
  };
}

/**
 * Checks whether Origin Private File System (OPFS) writable streams are supported.
 */
async function getOPFSRoot(): Promise<FileSystemDirectoryHandle | null> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.getDirectory) {
      return await navigator.storage.getDirectory();
    }
  } catch {
    // Restricted context or unsupported browser
  }
  return null;
}

/**
 * Stores large raw video files inside Origin Private File System (OPFS) to keep RAM low.
 * Falls back to IndexedDB Blob storage automatically if OPFS is unavailable.
 */
export async function saveVideoToOPFS(opfsFileName: string, file: Blob): Promise<void> {
  const root = await getOPFSRoot();
  if (root) {
    try {
      const handle = await root.getFileHandle(opfsFileName, { create: true });
      if (typeof handle.createWritable === 'function') {
        const writable = await handle.createWritable();
        if (typeof file.stream === 'function') {
          await file.stream().pipeTo(writable);
        } else {
          await writable.write(file);
          await writable.close();
        }
        return;
      }
    } catch {
      // Fall through to IndexedDB blob storage
    }
  }
  await db.fallbackMedia.put({ opfsFileName, blob: file });
}

export async function loadVideoFromOPFS(opfsFileName: string): Promise<Blob | null> {
  const root = await getOPFSRoot();
  if (root) {
    try {
      const handle = await root.getFileHandle(opfsFileName);
      const file = await handle.getFile();
      if (file && file.size > 0) return file;
    } catch {
      // Check fallback table next
    }
  }
  const rec = await db.fallbackMedia.get(opfsFileName);
  return rec ? rec.blob : null;
}

export async function deleteVideoFromOPFS(opfsFileName: string): Promise<void> {
  const root = await getOPFSRoot();
  if (root) {
    try {
      await root.removeEntry(opfsFileName);
    } catch {
      // Entry may not exist in OPFS
    }
  }
  await db.fallbackMedia.delete(opfsFileName).catch(() => undefined);
}

export async function saveProjectRecord(record: ProjectRecord): Promise<void> {
  await db.projects.put(record);
  broadcastProjectSync('PROJECT_UPDATED', record.id);
}

export async function removeProjectAndMedia(id: string, opfsFileName: string): Promise<void> {
  await db.projects.delete(id);
  await deleteVideoFromOPFS(opfsFileName);
  broadcastProjectSync('PROJECT_DELETED', id);
}
