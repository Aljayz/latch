import { ArrowLeft, ChevronRight, Laptop, RefreshCw } from 'lucide-react-native';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';

import { describeError } from '../api/hostClient';
import { ActionButton } from '../components/ActionButton';
import { NodeOffCard } from '../components/NodeOffCard';
import {
  isTailnetAvailable,
  listPeers,
  needsSignIn,
  startNode,
  useNodeStatus,
} from '../network/tailnetNode';
import type { TailnetPeer } from '../network/tailnetNode';
import { nodePhase } from '../network/tailnetToggle';
import { isNodeOff } from '../network/tailnetView';

const PEER_POLL_MS = 5000;

type Props = {
  onPick: (peer: TailnetPeer) => void;
  onManual: () => void;
  /** Set when the list was opened from Settings, so it can go back. */
  onBack?: () => void;
};

/** The machines in the tailnet. The person taps the laptop, then types a token. */
export function HostPickerScreen({ onPick, onManual, onBack }: Props) {
  const [peers, setPeers] = useState<TailnetPeer[]>([]);
  const [node, refreshNode] = useNodeStatus(3000);
  // The person turned the node off on purpose. No host call can work, and the
  // card turns it back on with the saved sign-in.
  const off = isTailnetAvailable() && isNodeOff(node);
  // The tap, held until the node connects, so the card shows the start at once.
  const [starting, setStarting] = useState(false);
  const [nodeError, setNodeError] = useState<string | null>(null);
  const phase = nodePhase(node, starting ? 'start' : null);
  const [tick, setTick] = useState(0);

  const turnOn = useCallback(async () => {
    setNodeError(null);
    setStarting(true);
    try {
      await startNode();
      refreshNode();
    } catch (err) {
      setStarting(false);
      setNodeError(describeError(err));
    }
  }, [refreshNode]);

  // Drop the tap state when the node answers, so the list polls again.
  useEffect(() => {
    if (starting && (node.state === 'connected' || needsSignIn(node))) {
      setStarting(false);
    }
  }, [node, starting]);

  useEffect(() => {
    if (off || starting) {
      setPeers([]);
      return;
    }
    const read = () => {
      const next = listPeers();
      setPeers((prev) =>
        prev.length === next.length &&
        prev.every(
          (item, index) =>
            item.hostname === next[index]?.hostname && item.online === next[index]?.online,
        )
          ? prev
          : next,
      );
    };
    read();
    const timer = setInterval(read, PEER_POLL_MS);
    return () => clearInterval(timer);
  }, [tick, off, starting]);

  const connected = node.state === 'connected';

  return (
    <ScrollView
      className="flex-1 bg-ink-950"
      contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 24, paddingBottom: 40 }}
    >
      {onBack ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back to settings"
          onPress={onBack}
          className="mb-4 h-10 w-10 items-center justify-center rounded-2xl border border-ink-700 bg-ink-900"
        >
          <ArrowLeft size={18} color="#C3CBD8" />
        </Pressable>
      ) : null}

      <Text className="text-[11px] uppercase tracking-[4px] text-fog-500">Step 2 of 3</Text>
      <Text className="mt-3 text-3xl font-semibold text-fog-100">Pick your laptop</Text>
      <Text className="mt-2 text-sm leading-5 text-fog-400">
        These are the machines in your tailnet. Tap the Mint laptop that runs the Latch host.
      </Text>

      {off || starting ? (
        <NodeOffCard
          mode={starting ? (phase === 'starting' ? 'starting' : 'off') : 'off'}
          error={nodeError}
          onTurnOn={() => void turnOn()}
        />
      ) : peers.length === 0 ? (
        <View className="mt-8 rounded-2xl border border-ink-700 bg-ink-900 p-5">
          <View className="flex-row items-center">
            <Laptop size={18} color="#8A94A6" />
            <Text className="ml-3 text-sm font-semibold text-fog-100">No machine yet</Text>
          </View>
          <Text className="mt-2 text-sm leading-5 text-fog-400">
            {connected
              ? 'Your tailnet has no other machine. Turn Tailscale on for the Mint laptop, then refresh.'
              : 'The node is not connected yet. Go back one step and turn the tailnet on.'}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => setTick((value) => value + 1)}
            className="mt-4 flex-row items-center self-start py-1"
          >
            <RefreshCw size={14} color="#59E0B0" />
            <Text className="ml-2 text-sm text-mint-400">Refresh the list</Text>
          </Pressable>
        </View>
      ) : (
        <View className="mt-6">
          {peers.map((peer) => (
            <Pressable
              key={peer.hostname}
              accessibilityRole="button"
              accessibilityLabel={`Use ${peer.hostname}`}
              onPress={() => onPick(peer)}
              className="mt-2 flex-row items-center rounded-2xl border border-ink-700 bg-ink-900 px-4 py-4"
            >
              <View
                className={`h-2 w-2 rounded-full ${peer.online ? 'bg-mint-400' : 'bg-fog-500'}`}
              />
              <View className="ml-3 flex-1 pr-2">
                <Text className="text-base text-fog-100">{peer.hostname}</Text>
                <Text className="mt-0.5 font-mono text-[11px] text-fog-500">
                  {peer.dnsName || peer.ip || 'no address'}
                </Text>
              </View>
              <ChevronRight size={18} color="#8A94A6" />
            </Pressable>
          ))}
        </View>
      )}

      {off ? null : (
        <View className="mt-8">
          <ActionButton
            label="Refresh"
            onPress={() => setTick((value) => value + 1)}
            variant="ghost"
          />
        </View>
      )}

      <Pressable
        accessibilityRole="button"
        onPress={onManual}
        className="mt-6 items-center py-2"
      >
        <Text className="text-sm text-fog-400">Type the address by hand</Text>
      </Pressable>
    </ScrollView>
  );
}
