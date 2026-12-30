import { invoke } from '@tauri-apps/api/core';
import { canUseTauriCommands, type InvokeCommand } from './desktop-host';

export type ScreenDevice = Readonly<{
  id: string;
  name: string;
  os: string;
  online: boolean;
  compatible: boolean;
}>;
export type CloudMachine = Readonly<{
  canControl?: boolean;
  id: string;
  name: string;
  status: 'ready' | 'starting' | 'sleeping' | 'headless' | 'unavailable';
}>;
export type CloudAccount = Readonly<{
  accountId: string;
  email: string;
  subscribed: boolean;
  machines: CloudMachine[];
}>;
type Credentials = Readonly<{ username: string; password: string }>;

export interface ScreenDirectory {
  available: boolean;
  devices(): Promise<ScreenDevice[]>;
  savedDevices(): Promise<{ id: string; name: string }[]>;
  credentials(
    id: string,
    action: 'load' | 'save' | 'forget',
    value?: Credentials,
    relayId?: string,
  ): Promise<Credentials | null>;
  account(): Promise<CloudAccount | null | 'unconfigured'>;
  signIn(): Promise<CloudAccount>;
  cancelSignIn(): Promise<void>;
  signOut(): Promise<void>;
  manageSubscription(): Promise<void>;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function label(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= 512 &&
    !/[\p{Cc}\p{Bidi_Control}]/u.test(value)
  );
}

function destination(
  value: unknown,
): value is Record<string, unknown> & { id: string; name: string } {
  return (
    object(value) &&
    typeof value.id === 'string' &&
    /^[a-zA-Z0-9_-]{1,128}$/.test(value.id) &&
    label(value.name)
  );
}

function machine(value: unknown): value is CloudMachine {
  return (
    destination(value) &&
    (value.canControl === undefined || typeof value.canControl === 'boolean') &&
    (value.status === 'ready' ||
      value.status === 'starting' ||
      value.status === 'sleeping' ||
      value.status === 'headless' ||
      value.status === 'unavailable')
  );
}

function device(value: unknown): value is ScreenDevice {
  return (
    destination(value) &&
    label(value.os) &&
    typeof value.online === 'boolean' &&
    typeof value.compatible === 'boolean'
  );
}

function invalid(): never {
  throw new Error('Chat could not read the screen directory. Try refreshing.');
}

function account(value: unknown): CloudAccount {
  if (
    !object(value) ||
    !label(value.accountId) ||
    !label(value.email) ||
    typeof value.subscribed !== 'boolean' ||
    !Array.isArray(value.machines) ||
    value.machines.length > 500 ||
    !value.machines.every(machine) ||
    (!value.subscribed && value.machines.length)
  )
    invalid();
  return {
    accountId: value.accountId,
    email: value.email,
    subscribed: value.subscribed,
    machines: value.machines,
  };
}

export function createScreenDirectory(
  call: InvokeCommand = invoke as InvokeCommand,
  available = canUseTauriCommands(),
): ScreenDirectory {
  async function request(command: string, args?: Record<string, unknown>) {
    if (!available) throw new Error('Open the desktop app to view screens.');
    try {
      return await call(command, args);
    } catch (error) {
      // Native commands return user-facing errors only. Discard transport diagnostics.
      throw new Error(
        typeof error === 'string' && label(error)
          ? error
          : 'Chat could not reach the screen service. Try again.',
      );
    }
  }
  return {
    available,
    async devices() {
      const result = await request('coven_screen_devices');
      if (!Array.isArray(result) || result.length > 4096 || !result.every(device)) invalid();
      return result;
    },
    async savedDevices() {
      const result = await request('coven_screen_saved_devices');
      if (!Array.isArray(result) || result.length > 4096 || !result.every(destination)) invalid();
      return result.map(({ id, name }) => ({ id, name }));
    },
    async credentials(id, action, value, relayId) {
      if (action !== 'forget' && !relayId) invalid();
      const result = await request('coven_screen_credentials', {
        id,
        action,
        ...(action === 'save' ? value : {}),
        ...(action === 'forget' ? {} : { relayId }),
      });
      if (result == null) return null;
      if (
        action !== 'load' ||
        !object(result) ||
        typeof result.username !== 'string' ||
        typeof result.password !== 'string'
      )
        invalid();
      return { username: result.username, password: result.password };
    },
    async account() {
      const result = await request('coven_screen_account');
      if (object(result) && result.configured === false) return 'unconfigured';
      return result === null ? null : account(result);
    },
    async signIn() {
      return account(await request('coven_screen_sign_in'));
    },
    async signOut() {
      await request('coven_screen_sign_out');
    },
    async cancelSignIn() {
      await request('coven_screen_cancel_sign_in');
    },
    async manageSubscription() {
      await request('coven_screen_subscription');
    },
  };
}

export const screenDirectory = createScreenDirectory();
