import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const K = {
  events: 'haru.events.v1',
  logs: 'haru.logs.v1',
  settings: 'haru.settings.v1',
  apiKey: 'haru.apiKey',
};

export const DEFAULT_SETTINGS = {
  dailyOn: true,
  dailyTime: '21:00',
  remindOn: true,
  remindTime: '20:00',
};

async function readJSON(key, fallback) {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export async function loadAll() {
  const [events, logs, settings] = await Promise.all([
    readJSON(K.events, []),
    readJSON(K.logs, {}),
    readJSON(K.settings, {}),
  ]);
  return {
    events: Array.isArray(events) ? events : [],
    logs: logs && typeof logs === 'object' ? logs : {},
    settings: { ...DEFAULT_SETTINGS, ...settings },
  };
}

export const saveEvents = (events) => AsyncStorage.setItem(K.events, JSON.stringify(events));
export const saveLogs = (logs) => AsyncStorage.setItem(K.logs, JSON.stringify(logs));
export const saveSettings = (s) => AsyncStorage.setItem(K.settings, JSON.stringify(s));

// The API key lives in the OS keychain/keystore on the phone. SecureStore has
// no web implementation, so the web preview falls back to AsyncStorage.
const secure = Platform.OS !== 'web';

export async function getApiKey() {
  try {
    return (secure ? await SecureStore.getItemAsync(K.apiKey) : await AsyncStorage.getItem(K.apiKey)) || '';
  } catch {
    return '';
  }
}

export async function setApiKey(v) {
  if (!v) {
    return secure ? SecureStore.deleteItemAsync(K.apiKey) : AsyncStorage.removeItem(K.apiKey);
  }
  return secure ? SecureStore.setItemAsync(K.apiKey, v) : AsyncStorage.setItem(K.apiKey, v);
}
