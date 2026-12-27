import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const configuredTenantRoot = process.env.QUEEN_TENANT_DIR?.trim();
export const TENANT_ROOT = configuredTenantRoot ? resolve(configuredTenantRoot) : ROOT_DIR;
export const IS_TENANT_INSTANCE = Boolean(configuredTenantRoot);

export const DATA_DIR = IS_TENANT_INSTANCE ? join(TENANT_ROOT, 'data') : join(ROOT_DIR, 'data');
export const AUTH_DIR = IS_TENANT_INSTANCE ? join(TENANT_ROOT, '.auth_info') : join(ROOT_DIR, '.auth_info');
export const ENV_FILE = process.env.QUEEN_ENV_FILE?.trim()
  ? resolve(process.env.QUEEN_ENV_FILE.trim())
  : (IS_TENANT_INSTANCE ? join(TENANT_ROOT, '.env') : join(ROOT_DIR, '.env'));
export const TMP_DIR = join(DATA_DIR, 'tmp');
export const OWNER_SETTINGS_FILE = join(DATA_DIR, 'owner-settings.json');
export const GROUP_STATE_FILE = join(DATA_DIR, 'group-state.json');

export const DEFAULT_MENU_IMAGE_URL = process.env.MENU_IMAGE_URL?.trim() || 'https://files.catbox.moe/5gqqnk.jpg';
export const DEFAULT_MENU_AUDIO_URL = process.env.MENU_AUDIO_URL?.trim() || 'https://files.catbox.moe/w3vjp7.mp3';
