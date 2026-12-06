'use client';

import { useConnect, useConnection, useConnectors, useDisconnect, useSwitchChain } from 'wagmi';
import { baseSepolia } from 'wagmi/chains';

const short = (a?: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '');

export function ConnectWallet() {
  const { address, chainId, isConnected, status } = useConnection();
  const connectors = useConnectors();
  const connect = useConnect();
  const disconnect = useDisconnect();
  const switchChain = useSwitchChain();

  if (!isConnected) {
    const injectedConnector = connectors[0];
    return (
      <div className="flex items-center gap-2">
        <button
          className="btn btn-primary"
          disabled={!injectedConnector || connect.isPending || status === 'reconnecting'}
          onClick={() => injectedConnector && connect.mutate({ connector: injectedConnector })}
        >
          {connect.isPending ? 'Connecting…' : 'Connect wallet'}
        </button>
        {connect.error && <span className="text-xs text-red-600">{connect.error.message.split('\n')[0]}</span>}
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {chainId !== baseSepolia.id && (
        <button
          className="btn btn-warn"
          disabled={switchChain.isPending}
          onClick={() => switchChain.mutate({ chainId: baseSepolia.id })}
        >
          Switch to Base Sepolia
        </button>
      )}
      <span className="rounded-md border border-[var(--border)] px-2 py-1 font-mono text-sm" title={address}>
        {short(address)}
      </span>
      <button className="btn" onClick={() => disconnect.mutate()}>
        Disconnect
      </button>
    </div>
  );
}
