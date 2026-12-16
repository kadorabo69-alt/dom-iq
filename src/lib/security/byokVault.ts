const DB_NAME = 'domiq-byok-vault';
const DB_VERSION = 1;
const KEY_STORE = 'device-keys';
const SECRET_STORE = 'encrypted-secrets';
const DEVICE_KEY_ID = 'aes-gcm-master';
const GEMINI_KEY_ID = 'gemini-byok';

interface EncryptedSecretRecord {
  id: string;
  iv: Uint8Array;
  ciphertext: Uint8Array;
  updatedAt: number;
}

export function isValidGoogleAiKeyFormat(rawKey: string): boolean {
  const trimmed = rawKey.trim();
  if (trimmed.length < 20 || /\s/.test(trimmed)) {
    return false;
  }
  return trimmed.startsWith('AQ.') || trimmed.startsWith('AIza');
}

function toStrictBytes(input: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(input.byteLength));
  copy.set(input);
  return copy;
}

function openVaultDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(KEY_STORE)) {
        db.createObjectStore(KEY_STORE);
      }
      if (!db.objectStoreNames.contains(SECRET_STORE)) {
        db.createObjectStore(SECRET_STORE, { keyPath: 'id' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
  });
}

function idbGet<T>(db: IDBDatabase, storeName: string, key: IDBValidKey): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB read failed'));
  });
}

function idbPut(
  db: IDBDatabase,
  storeName: string,
  value: unknown,
  key?: IDBValidKey,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = key !== undefined ? store.put(value, key) : store.put(value);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error('IndexedDB write failed'));
  });
}

function idbDelete(db: IDBDatabase, storeName: string, key: IDBValidKey): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).delete(key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error('IndexedDB delete failed'));
  });
}

async function getOrCreateDeviceKey(db: IDBDatabase): Promise<CryptoKey> {
  const existing = await idbGet<CryptoKey>(db, KEY_STORE, DEVICE_KEY_ID);
  if (existing) {
    return existing;
  }

  const created = await window.crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );

  await idbPut(db, KEY_STORE, created, DEVICE_KEY_ID);
  return created;
}

export async function saveByokApiKey(rawApiKey: string): Promise<void> {
  const trimmed = rawApiKey.trim();
  if (!isValidGoogleAiKeyFormat(trimmed)) {
    throw new Error('Invalid Google AI Studio API key format');
  }

  const db = await openVaultDb();
  try {
    const key = await getOrCreateDeviceKey(db);
    const iv = window.crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
    const plaintext = toStrictBytes(new TextEncoder().encode(trimmed));

    const encryptedBuffer = await window.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      plaintext,
    );

    const record: EncryptedSecretRecord = {
      id: GEMINI_KEY_ID,
      iv,
      ciphertext: new Uint8Array(encryptedBuffer),
      updatedAt: Date.now(),
    };

    await idbPut(db, SECRET_STORE, record);
  } finally {
    db.close();
  }
}

export async function loadByokApiKey(): Promise<string | null> {
  const db = await openVaultDb();
  try {
    const [key, record] = await Promise.all([
      idbGet<CryptoKey>(db, KEY_STORE, DEVICE_KEY_ID),
      idbGet<EncryptedSecretRecord>(db, SECRET_STORE, GEMINI_KEY_ID),
    ]);

    if (!key || !record) {
      return null;
    }

    const decryptedBuffer = await window.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: toStrictBytes(record.iv) },
      key,
      toStrictBytes(record.ciphertext),
    );

    return new TextDecoder().decode(decryptedBuffer);
  } finally {
    db.close();
  }
}

export async function hasByokApiKey(): Promise<boolean> {
  try {
    const db = await openVaultDb();
    try {
      const [key, record] = await Promise.all([
        idbGet<CryptoKey>(db, KEY_STORE, DEVICE_KEY_ID),
        idbGet<EncryptedSecretRecord>(db, SECRET_STORE, GEMINI_KEY_ID),
      ]);
      return Boolean(key && record && record.ciphertext.byteLength > 0);
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

export async function clearByokApiKey(): Promise<void> {
  const db = await openVaultDb();
  try {
    await idbDelete(db, SECRET_STORE, GEMINI_KEY_ID);
  } finally {
    db.close();
  }
}