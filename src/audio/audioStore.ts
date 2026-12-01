import { SceneAudioAsset, TtsVoiceName } from '../types/studio';

/**
 * Saves each scene's original voice file (not the decoded AudioBuffer) in IndexedDB,
 * so voices survive a page reload. On load we decode + master them again.
 * Everything here fails quietly: if IndexedDB is blocked, the app just works in memory like before.
 */

const DB_NAME = 'varnan_studio_audio_v1';
const STORE = 'scene_audio';
const BGM_STORE = 'custom_bgm';

export interface StoredSceneAudio {
  key: string;
  projectId: string;
  sceneId: string;
  blob: Blob;
  source: SceneAudioAsset['source'];
  voiceName?: TtsVoiceName;
  narrationAtGeneration?: string;
  savedAt: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB not available'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) {
        req.result.createObjectStore(STORE, { keyPath: 'key' });
      }
      if (!req.result.objectStoreNames.contains(BGM_STORE)) {
        req.result.createObjectStore(BGM_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Could not open audio storage'));
  });
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Audio storage request failed'));
  });
}

function makeKey(projectId: string, sceneId: string): string {
  return `${projectId}::${sceneId}`;
}

export async function saveSceneAudio(projectId: string, asset: SceneAudioAsset): Promise<void> {
  if (!asset.sourceBlob) return;
  try {
    const db = await openDb();
    const record: StoredSceneAudio = {
      key: makeKey(projectId, asset.sceneId),
      projectId,
      sceneId: asset.sceneId,
      blob: asset.sourceBlob,
      source: asset.source,
      voiceName: asset.voiceName,
      narrationAtGeneration: asset.narrationAtGeneration,
      savedAt: Date.now(),
    };
    const tx = db.transaction(STORE, 'readwrite');
    await requestToPromise(tx.objectStore(STORE).put(record));
    db.close();
  } catch {
    // storage blocked or full: keep working in memory
  }
}

export async function deleteSceneAudio(projectId: string, sceneId: string): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE, 'readwrite');
    await requestToPromise(tx.objectStore(STORE).delete(makeKey(projectId, sceneId)));
    db.close();
  } catch {
    // ignore
  }
}

export async function loadProjectAudio(projectId: string): Promise<StoredSceneAudio[]> {
  try {
    const db = await openDb();
    const all = await requestToPromise(
      db.transaction(STORE, 'readonly').objectStore(STORE).getAll() as IDBRequest<StoredSceneAudio[]>
    );
    db.close();
    return all.filter((r) => r.projectId === projectId);
  } catch {
    return [];
  }
}

/** Only one project is kept in localStorage, so audio of any other project can never be reached again. */
export async function pruneAudioExcept(projectId: string): Promise<void> {
  try {
    const db = await openDb();
    const store = db.transaction(STORE, 'readwrite').objectStore(STORE);
    const keys = await requestToPromise(store.getAllKeys() as IDBRequest<IDBValidKey[]>);
    for (const k of keys) {
      if (typeof k === 'string' && !k.startsWith(`${projectId}::`)) {
        store.delete(k);
      }
    }
    db.close();
  } catch {
    // ignore
  }
}

/** The user's custom background music file (one slot, shared by all projects). */
export async function saveCustomBgm(file: Blob, name: string): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction(BGM_STORE, 'readwrite');
    await requestToPromise(tx.objectStore(BGM_STORE).put({ blob: file, name }, 'current'));
    db.close();
  } catch {
    // storage blocked or full: BGM still works until the page is reloaded
  }
}

export async function loadCustomBgm(): Promise<{ blob: Blob; name: string } | null> {
  try {
    const db = await openDb();
    const rec = await requestToPromise(
      db.transaction(BGM_STORE, 'readonly').objectStore(BGM_STORE).get('current') as IDBRequest<
        { blob: Blob; name: string } | undefined
      >
    );
    db.close();
    return rec ?? null;
  } catch {
    return null;
  }
}
