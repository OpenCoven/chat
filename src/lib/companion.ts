import { invoke } from '@tauri-apps/api/core';
import { canUseTauriCommands, type InvokeCommand } from './desktop-host';

export type CompanionNetwork = 'lan' | 'tailscale';
export type CompanionStatus = {
  enabled: boolean;
  restoreOnLaunch?: boolean;
  pairingLink?: string;
  error?: string;
  /** The saved network choice. */
  network?: CompanionNetwork;
  /** Whether this Mac has a Tailscale address right now. */
  tailscaleAvailable?: boolean;
};
export interface Companion {
  status(): Promise<CompanionStatus>;
  enable(restoreOnLaunch?: boolean): Promise<CompanionStatus>;
  disable(): Promise<CompanionStatus>;
  forget(): Promise<CompanionStatus>;
  setNetwork(network: CompanionNetwork): Promise<CompanionStatus>;
}

export function createCompanion(
  options: { available?: () => boolean; invoke?: InvokeCommand } = {},
): Companion {
  async function call(command: string, args?: Record<string, unknown>): Promise<CompanionStatus> {
    if (!(options.available ?? canUseTauriCommands)())
      throw new Error('iPhone pairing requires the desktop app.');
    const value = await (args
      ? (options.invoke ?? invoke)(command, args)
      : (options.invoke ?? invoke)(command));
    if (
      typeof value !== 'object' ||
      value === null ||
      !('enabled' in value) ||
      typeof value.enabled !== 'boolean' ||
      ('pairingLink' in value &&
        (typeof value.pairingLink !== 'string' ||
          value.pairingLink.length > 2048 ||
          !value.pairingLink.startsWith('coven-chat://pair?'))) ||
      ('error' in value && (typeof value.error !== 'string' || value.error.length > 2048)) ||
      ('network' in value && value.network !== 'lan' && value.network !== 'tailscale') ||
      ('restoreOnLaunch' in value && typeof value.restoreOnLaunch !== 'boolean') ||
      ('tailscaleAvailable' in value && typeof value.tailscaleAvailable !== 'boolean')
    )
      throw new Error('The desktop returned an invalid companion status.');
    return value as CompanionStatus;
  }
  return {
    status: () => call('companion_status'),
    enable: (restoreOnLaunch) =>
      call('companion_enable', restoreOnLaunch === undefined ? undefined : { restoreOnLaunch }),
    disable: () => call('companion_disable'),
    forget: () => call('companion_forget'),
    setNetwork: (network) => call('companion_set_network', { network }),
  };
}
export const defaultCompanion = createCompanion();
