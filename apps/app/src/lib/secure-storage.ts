// Small key-value store for credentials. iOS/Android: Keychain / Keystore via expo-secure-store.
// The web build (and Tauri) uses secure-storage.web.ts.
import * as SecureStore from "expo-secure-store";

const opts: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
};

export async function getSecureItem(key: string): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(key, opts);
  } catch {
    // A Keychain entry from a previous install with other options can fail to decrypt.
    await SecureStore.deleteItemAsync(key, opts).catch(() => {});
    return null;
  }
}

export async function setSecureItem(key: string, value: string): Promise<void> {
  await SecureStore.setItemAsync(key, value, opts);
}

export async function deleteSecureItem(key: string): Promise<void> {
  await SecureStore.deleteItemAsync(key, opts);
}
