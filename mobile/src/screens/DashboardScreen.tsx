import { Ionicons } from '@expo/vector-icons';
import {
  BatteryCharging,
  Lock,
  LockOpen,
  LogIn,
  LogOut,
  Plug,
  Power,
  RefreshCw,
  RotateCcw,
  Settings,
} from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  Vibration,
  View,
} from 'react-native';

import {
  describeError,
  fetchStatus,
  lockHost,
  logoutHost,
  rebootHost,
  shutdownHost,
  unlockHost,
} from '../api/hostClient';
import { ActionButton } from '../components/ActionButton';
import { BatteryGauge } from '../components/BatteryGauge';
import { Card } from '../components/Card';
import { ConnectionPill } from '../components/ConnectionPill';
import { AdminRequestCard } from '../components/AdminRequestCard';
import { LoginSheet } from '../components/LoginSheet';
import { windowLabel } from '../network/adminApprovalView';
import { useApprovals } from '../network/adminApprovals';
import { useRequestNotifications } from '../notifications/requestNotifications';
import { MediaCard } from '../components/MediaCard';
import { ModeChip } from '../components/ModeChip';
import { NodeOffCard, type NodeCardMode } from '../components/NodeOffCard';
import { ScheduleCard } from '../components/ScheduleCard';
import { StatCell } from '../components/StatCell';
import { TailnetSwitch } from '../components/TailnetSwitch';
import { useTailnetStatus } from '../network/tailnetStatus';
import {
  isTailnetAvailable,
  needsSignIn,
  startNode,
  stopNode,
  useNodeStatus,
} from '../network/tailnetNode';
import { nodePhase, pillLabel, runToggle, toggleAction, type NodePending } from '../network/tailnetToggle';
import { isNodeOff } from '../network/tailnetView';
import { requireDeviceUnlock } from '../security/deviceAuth';
import type { HostConfig, HostStatus } from '../types';

const REFRESH_MS = 30_000;
const REBOOT_GRACE_MS = 90_000;
const REBOOT_RETRY_MS = 45_000;
/** A start or a stop that never settles must not hold the screen for good. */
const NODE_PENDING_MS = 90_000;

/** A short vibration, so the tap feels tactile. expo-haptics is not installed. */
function tapFeedback() {
  try {
    Vibration.vibrate(10);
  } catch {
    // A phone with no motor simply stays still.
  }
}

type PowerAction = 'reboot' | 'shutdown';
type PendingPower = { action: PowerAction; at: number };

function formatDuration(seconds: number): string {
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

function formatTime(date: Date | null): string {
  if (!date) {
    return 'never';
  }
  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

type Props = {
  config: HostConfig;
  onOpenSettings: () => void;
  /** The saved phone login changed, so the lock gate must read it again. */
  onPhoneLoginChange?: () => void;
};

export function DashboardScreen({ config, onOpenSettings, onPhoneLoginChange }: Props) {
  const tailnet = useTailnetStatus(config);
  // The node is separate from the host: it can be off while a host is saved.
  const [node, refreshNode] = useNodeStatus(5000);
  const nodeAvailable = isTailnetAvailable();
  // The node action the person tapped, held until the node reaches it. The
  // screen answers on the first frame, not on the next status poll.
  const [pending, setPending] = useState<NodePending>(null);
  const [nodeError, setNodeError] = useState<string | null>(null);
  const phase = nodeAvailable ? nodePhase(node, pending) : 'connected';
  const nodeBusy = pending !== null;
  // The person turned the node off on purpose. A host call can only fail, so
  // the screen shows the turn-on card instead and stops polling.
  const nodeOff = nodeAvailable && isNodeOff(node);
  // A node that is starting is not connected yet either. A host call then can
  // only fail, so the screen waits one poll instead of showing an error.
  const tailnetUp = !isTailnetAvailable() || node.state === 'connected';
  // Admin requests are read only while the host is reachable, and the phone
  // asks for its own unlock before any answer goes back.
  const approvals = useApprovals(config, tailnetUp);
  // A request that arrives while this screen is in the background also goes to
  // the notification shade, where Allow and Deny work without opening the app.
  useRequestNotifications(approvals.pending, approvals.decide);
  const [status, setStatus] = useState<HostStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [locking, setLocking] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [powerBusy, setPowerBusy] = useState<PowerAction | null>(null);
  const [power, setPower] = useState<PendingPower | null>(null);
  const powerRef = useRef<PendingPower | null>(null);
  const [loginOpen, setLoginOpen] = useState(false);

  const markPower = useCallback((action: PowerAction) => {
    const next = { action, at: Date.now() };
    powerRef.current = next;
    setPower(next);
  }, []);

  const refresh = useCallback(async () => {
    // No host call while the private network is off or still starting: it
    // would only fail.
    if (nodeOff || !tailnetUp) {
      return;
    }
    setRefreshing(true);
    try {
      const next = await fetchStatus(config);
      setStatus(next);
      setError(null);
      setUpdatedAt(new Date());
      if (powerRef.current?.action === 'reboot') {
        powerRef.current = null;
        setPower(null);
      }
    } catch (err) {
      const pending = powerRef.current;
      const inGrace =
        pending?.action === 'reboot' && Date.now() - pending.at < REBOOT_GRACE_MS;
      // A shutdown is final, and a reboot is expected to fail for a while.
      setError(pending && (pending.action === 'shutdown' || inGrace) ? null : describeError(err));
    } finally {
      setRefreshing(false);
    }
  }, [config, nodeOff, tailnetUp]);

  useEffect(() => {
    if (nodeOff || !tailnetUp) {
      setError(null);
      return;
    }
    refresh();
    const id = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(id);
  }, [refresh, nodeOff, tailnetUp]);

  useEffect(() => {
    if (power?.action !== 'reboot') {
      return;
    }
    const id = setTimeout(refresh, REBOOT_RETRY_MS);
    return () => clearTimeout(id);
  }, [power, refresh]);

  // Hold the tap state until the node shows what the person asked for, so the
  // card never snaps back to "Turn tailnet on" in the middle of a connection.
  useEffect(() => {
    if (pending === 'start' && (node.state === 'connected' || needsSignIn(node))) {
      setPending(null);
    }
    if (pending === 'stop' && isNodeOff(node)) {
      setPending(null);
    }
  }, [node, pending]);

  useEffect(() => {
    if (!pending) {
      return;
    }
    const id = setTimeout(() => setPending(null), NODE_PENDING_MS);
    return () => clearTimeout(id);
  }, [pending]);

  const startNodeNow = useCallback(async () => {
    setNodeError(null);
    setPending('start');
    try {
      await startNode();
      refreshNode();
    } catch (err) {
      setPending(null);
      setNodeError(describeError(err));
    }
  }, [refreshNode]);

  const stopNodeNow = useCallback(async () => {
    setNodeError(null);
    setPending('stop');
    try {
      await stopNode();
      refreshNode();
    } catch (err) {
      setPending(null);
      setNodeError(describeError(err));
    }
  }, [refreshNode]);

  // One tap on the header pill or on the card. runToggle ignores the tap while
  // a start or a stop runs, so a double tap cannot queue a second call.
  const toggleNode = useCallback(() => {
    if (toggleAction(phase) === null) {
      return;
    }
    tapFeedback();
    void runToggle(phase, { start: startNodeNow, stop: stopNodeNow });
  }, [phase, startNodeNow, stopNodeNow]);

  // The switch sits on the right the moment a start begins, so the tap shows
  // at once. It goes back to the left as soon as a stop begins.
  const switchOn = phase === 'connected' || phase === 'starting';
  const switchBusy = phase === 'starting' || phase === 'stopping';
  const switchLocked = toggleAction(phase) === null;

  const doLock = useCallback(async () => {
    setLocking(true);
    try {
      await lockHost(config);
      await refresh();
      Alert.alert('Screen locked', 'The Mint desktop is locked.');
    } catch (err) {
      Alert.alert('Could not lock', describeError(err));
    } finally {
      setLocking(false);
    }
  }, [config, refresh]);

  const doUnlock = useCallback(async () => {
    setUnlocking(true);
    try {
      const check = await requireDeviceUnlock('Confirm to unlock the laptop');
      if (!check.ok) {
        if (check.message !== 'Cancelled.') {
          Alert.alert('Not unlocked', check.message);
        }
        return;
      }
      const result = await unlockHost(config);
      await refresh();
      Alert.alert(
        result.unlocked ? 'Screen unlocked' : 'Screen was already unlocked',
        result.unlocked
          ? `${config.label} is unlocked now.`
          : `${config.label} was not locked.`,
      );
    } catch (err) {
      Alert.alert('Could not unlock', describeError(err));
    } finally {
      setUnlocking(false);
    }
  }, [config, refresh]);

  const askUnlock = useCallback(() => {
    Alert.alert(
      'Unlock the host screen?',
      `This opens ${config.label} without the Linux password. Your phone asks for its own screen lock first.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Unlock', style: 'destructive', onPress: doUnlock },
      ],
    );
  }, [config.label, doUnlock]);

  const doLogout = useCallback(async () => {
    setLoggingOut(true);
    try {
      const check = await requireDeviceUnlock('Confirm laptop log out');
      if (!check.ok) {
        if (check.message !== 'Cancelled.') {
          Alert.alert('Not sent', check.message);
        }
        return;
      }
      const result = await logoutHost(config);
      if (!result.loggedOut) {
        throw new Error('The host did not end the session.');
      }
      await refresh();
      Alert.alert('Logged out', `${config.label} is back at the login screen.`);
    } catch (err) {
      Alert.alert('Could not log out', describeError(err));
    } finally {
      setLoggingOut(false);
    }
  }, [config, refresh]);

  const askLogout = useCallback(() => {
    Alert.alert(
      'Log out of the laptop?',
      `${config.label} closes the desktop session and shows its login screen. Open apps close.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Log out', style: 'destructive', onPress: () => void doLogout() },
      ],
    );
  }, [config.label, doLogout]);

  const askLock = useCallback(() => {
    Alert.alert('Lock the host screen?', `This locks ${config.label} right now.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Lock', style: 'destructive', onPress: doLock },
    ]);
  }, [config.label, doLock]);

  const runPower = useCallback(
    async (action: PowerAction) => {
      setPowerBusy(action);
      try {
        const check = await requireDeviceUnlock(
          action === 'reboot' ? 'Confirm laptop reboot' : 'Confirm laptop shutdown',
        );
        if (!check.ok) {
          if (check.message !== 'Cancelled.') {
            Alert.alert('Not sent', check.message);
          }
          return;
        }
        const result =
          action === 'reboot' ? await rebootHost(config) : await shutdownHost(config);
        if (!result.scheduled) {
          throw new Error('The host did not queue the action.');
        }
        markPower(action);
        Alert.alert(
          action === 'reboot' ? 'Rebooting' : 'Shutting down',
          action === 'reboot'
            ? `${config.label} restarts now. It comes back in about a minute.`
            : `${config.label} is powering off. It stays offline until you turn it on again.`,
        );
      } catch (err) {
        Alert.alert('Could not send the command', describeError(err));
      } finally {
        setPowerBusy(null);
      }
    },
    [config, markPower],
  );

  const askPower = useCallback(
    (action: PowerAction) => {
      Alert.alert(
        action === 'reboot' ? 'Reboot the laptop?' : 'Shut down the laptop?',
        action === 'reboot'
          ? `${config.label} restarts. Its Tailscale link drops for about a minute.`
          : `${config.label} powers off. This app cannot wake it again unless Wake-on-LAN is set up.`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: action === 'reboot' ? 'Reboot' : 'Shut down',
            style: 'destructive',
            onPress: () => runPower(action),
          },
        ],
      );
    },
    [config.label, runPower],
  );

  const battery = status?.battery;
  const screen = status?.screen;
  const present = battery?.present ?? false;
  const charging = battery?.status === 'Charging';
  const locked = screen?.active === true;
  const wayland = screen?.sessionType === 'wayland';
  // No desktop session yet: the laptop is at the login screen, or just booted.
  const noSession = screen?.sessionType === 'none' || screen?.code === 'no-session';
  const lockUnavailable = wayland || noSession;
  const draw = battery?.watts != null ? `${battery.watts.toFixed(1)} W` : '—';

  const loginState = status?.login ?? null;
  const canLogin = Boolean(loginState?.supported && (loginState?.greeter || noSession));

  const screenTitle = noSession
    ? 'At the login screen'
    : wayland
      ? 'Lock unavailable'
      : locked
        ? 'Screen locked'
        : 'Screen unlocked';
  const screenHint = noSession
    ? 'Use Log in to start the desktop from this phone.'
    : wayland
      ? 'Wayland session'
      : locked && screen?.secondsActive
        ? `Idle for ${formatDuration(screen.secondsActive)}`
        : `${screen?.sessionType === 'x11' ? 'X11' : (screen?.sessionType ?? '')} Cinnamon desktop`;

  // The node is off, starting or stopping: one card and no host calls. A saved
  // sign-in makes the start quick, and the screen returns to the dashboard by
  // itself once the node connects.
  if (nodeOff || nodeBusy) {
    const cardMode: NodeCardMode =
      phase === 'starting' ? 'starting' : phase === 'stopping' ? 'stopping' : 'off';
    return (
      <ScrollView
        className="flex-1 bg-ink-950"
        contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 40 }}
      >
        <View className="flex-row items-start justify-between">
          <View className="flex-1 pr-3">
            <Text className="text-[11px] uppercase tracking-[4px] text-fog-500">Latch</Text>
            <Text className="mt-1 text-2xl font-semibold text-fog-100">{config.label}</Text>
            <Text className="mt-1 text-xs text-fog-500">Tailnet {pillLabel(phase).toLowerCase()}</Text>
          </View>
          <View className="flex-row items-center">
            {nodeAvailable ? (
              <TailnetSwitch
                value={switchOn}
                busy={switchBusy}
                disabled={switchLocked}
                onPress={toggleNode}
                accessibilityHint="Turns the embedded tailnet on or off"
              />
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open settings"
              onPress={onOpenSettings}
              className="ml-2 rounded-2xl border border-ink-700 bg-ink-900 p-3"
            >
              <Settings size={20} color="#C3CBD8" />
            </Pressable>
          </View>
        </View>

        <NodeOffCard
          hostLabel={config.label}
          mode={cardMode}
          error={nodeError}
          onTurnOn={toggleNode}
        />
      </ScrollView>
    );
  }

  return (
    <ScrollView
      className="flex-1 bg-ink-950"
      contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 130 }}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor="#59E0B0" />
      }
    >
      <View className="flex-row items-start justify-between">
        <View>
          <Text className="text-[11px] uppercase tracking-[4px] text-fog-500">Latch</Text>
          <Text className="mt-1 text-2xl font-semibold text-fog-100">{config.label}</Text>
        </View>
        <View className="flex-row items-center">
          {nodeAvailable ? (
            <TailnetSwitch
              value={switchOn}
              busy={switchBusy}
              disabled={switchLocked}
              onPress={toggleNode}
              accessibilityHint="Turns the embedded tailnet on or off"
            />
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Open settings"
            onPress={onOpenSettings}
            className="ml-2 rounded-2xl border border-ink-700 bg-ink-900 p-3"
          >
            <Settings size={20} color="#C3CBD8" />
          </Pressable>
        </View>
      </View>

      {nodeError ? (
        <Text accessibilityLiveRegion="polite" className="mt-4 text-sm text-rose-400">
          {nodeError}
        </Text>
      ) : null}

      <View className="mt-4 flex-row flex-wrap items-center">
        <ConnectionPill state={tailnet.state} />
        {config ? <ModeChip config={config} /> : null}
      </View>

      {error ? (
        <View className="mt-4 flex-row items-start rounded-2xl border border-ink-700 bg-ink-900 p-4">
          <Ionicons name="warning-outline" size={18} color="#F2C14E" />
          <Text className="ml-3 flex-1 text-sm text-fog-300">{error}</Text>
        </View>
      ) : null}

      {power ? (
        <View className="mt-4 flex-row items-start rounded-2xl border border-ink-700 bg-ink-900 p-4">
          <Ionicons
            name={power.action === 'reboot' ? 'sync-outline' : 'power-outline'}
            size={18}
            color="#F2C14E"
          />
          <Text className="ml-3 flex-1 text-sm text-fog-300">
            {power.action === 'reboot'
              ? `Rebooting ${config.label}. It comes back in about a minute.`
              : `${config.label} is shutting down. It stays offline until you turn it on.`}
          </Text>
        </View>
      ) : null}

      <Card className="mt-5 items-center">
        <View className="w-full flex-row items-center justify-between">
          <Text className="text-[11px] uppercase tracking-[2px] text-fog-500">Battery</Text>
          <View className="flex-row items-center rounded-full border border-ink-700 px-2.5 py-1">
            {charging ? (
              <BatteryCharging size={12} color="#59E0B0" />
            ) : (
              <Plug size={12} color="#8A94A6" />
            )}
            <Text className="ml-1.5 text-[11px] text-fog-300">
              {battery?.status ?? 'unknown'}
            </Text>
          </View>
        </View>

        <View className="py-4">
          <BatteryGauge capacity={battery?.capacity ?? null} status={battery?.status ?? null} present={present} />
        </View>

        <View className="w-full flex-row border-t border-ink-700 pt-4">
          <StatCell
            label="Node"
            value={battery?.battery ?? 'AC'}
            hint={battery?.present ? 'kernel sysfs' : 'no battery node'}
          />
          <StatCell label="Draw" value={draw} hint={charging ? 'charging' : 'live'} />
          <StatCell label="Session" value={(screen?.sessionType ?? '—').toUpperCase()} hint="logind" />
        </View>
      </Card>

      {approvals.pending.map((item) => (
        <AdminRequestCard
          key={item.id}
          request={item}
          hasPassword={approvals.hasPassword}
          busy={approvals.busy}
          onDecide={(decision) => approvals.decide(decision, item)}
          onOpenSettings={onOpenSettings}
        />
      ))}
      {approvals.result ? (
        <Text accessibilityLiveRegion="polite" className="mt-3 text-center text-sm text-mint-300">
          {approvals.result}
        </Text>
      ) : null}
      {approvals.error ? (
        <Text accessibilityLiveRegion="polite" className="mt-3 text-sm text-rose-400">
          {approvals.error}
        </Text>
      ) : null}
      {approvals.windowSeconds ? (
        <View className="mt-3 flex-row items-center rounded-xl border border-ink-800 bg-ink-900 px-3 py-1.5">
          <View className="h-1.5 w-1.5 rounded-full bg-mint-400" />
          <Text className="ml-2 flex-1 py-1.5 text-xs leading-4 text-fog-300">
            {windowLabel(approvals.windowSeconds)}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Stop allowing sudo"
            accessibilityHint="The next command asks this phone again"
            accessibilityState={{ disabled: approvals.cancelling, busy: approvals.cancelling }}
            disabled={approvals.cancelling}
            onPress={approvals.cancelWindow}
            className="ml-2 min-h-[40px] justify-center px-2"
          >
            <Text className="text-[13px] font-medium text-rose-400">
              {approvals.cancelling ? 'Stopping…' : 'Stop'}
            </Text>
          </Pressable>
        </View>
      ) : null}

      <Card className="mt-4">
        <View className="flex-row items-center justify-between">
          <View className="flex-1 flex-row items-center">
            <View className="h-10 w-10 items-center justify-center rounded-2xl bg-ink-800">
              <Lock size={18} color={lockUnavailable ? '#F2C14E' : '#59E0B0'} />
            </View>
            <View className="ml-3 flex-1">
              <Text className="text-base font-semibold text-fog-100">{screenTitle}</Text>
              <Text className="mt-0.5 text-xs text-fog-400">{screenHint}</Text>
            </View>
          </View>
          <Ionicons
            name={locked ? 'lock-closed' : 'lock-open-outline'}
            size={18}
            color={locked ? '#59E0B0' : '#8A94A6'}
          />
        </View>
        {wayland ? (
          <Text className="mt-3 rounded-xl border border-ink-700 bg-ink-800 p-3 text-xs text-amber-400">
            Cinnamon screen lock needs an X11 session. Switch the login session to X11 to use it.
          </Text>
        ) : null}
        {noSession ? (
          <Text className="mt-3 rounded-xl border border-ink-700 bg-ink-800 p-3 text-xs text-amber-400">
            No desktop session is open. The laptop is at the login screen, or it is still starting.
          </Text>
        ) : null}
      </Card>

      <View className="mt-6">
        {canLogin ? (
          <ActionButton
            label="Log in"
            onPress={() => setLoginOpen(true)}
            icon={<LogIn size={18} color="#0A0C10" />}
          />
        ) : locked ? (
          <ActionButton
            label="Unlock screen"
            onPress={askUnlock}
            loading={unlocking}
            disabled={lockUnavailable}
            variant="ghost"
            icon={<LockOpen size={18} color="#F2F5F9" />}
          />
        ) : (
          <ActionButton
            label="Lock screen"
            onPress={askLock}
            loading={locking}
            disabled={lockUnavailable}
            icon={<Lock size={18} color="#0A0C10" />}
          />
        )}
        {noSession ? null : (
          <View className="mt-3">
            <ActionButton
              label="Log out"
              onPress={askLogout}
              loading={loggingOut}
              disabled={loggingOut}
              variant="ghost"
              icon={<LogOut size={18} color="#F2F5F9" />}
            />
          </View>
        )}
      </View>

      <MediaCard config={config} />

      <Card className="mt-4">
        <Text className="text-[11px] uppercase tracking-[2px] text-fog-500">Power</Text>
        <Text className="mt-2 text-xs text-fog-400">
          Your phone asks for its screen lock again before the host restarts or powers off.
        </Text>
        <View className="mt-4 flex-row">
          <View className="flex-1">
            <ActionButton
              label="Reboot"
              onPress={() => askPower('reboot')}
              loading={powerBusy === 'reboot'}
              disabled={powerBusy !== null}
              variant="ghost"
              icon={<RotateCcw size={18} color="#F2F5F9" />}
            />
          </View>
          <View className="ml-3 flex-1">
            <ActionButton
              label="Shut down"
              onPress={() => askPower('shutdown')}
              loading={powerBusy === 'shutdown'}
              disabled={powerBusy !== null}
              variant="danger"
              icon={<Power size={18} color="#F97066" />}
            />
          </View>
        </View>
      </Card>

      <ScheduleCard config={config} />

      <View className="mt-4 flex-row items-center justify-between">
        <Text className="text-xs text-fog-500">Updated {formatTime(updatedAt)}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Refresh status"
          onPress={refresh}
          disabled={refreshing}
          className="flex-row items-center px-2 py-1"
        >
          <RefreshCw size={14} color="#8A94A6" />
          <Text className="ml-1.5 text-xs text-fog-400">Refresh</Text>
        </Pressable>
      </View>

      {tailnet.detail ? (
        <Text className="mt-2 text-xs text-fog-500">{tailnet.detail}</Text>
      ) : null}

      <LoginSheet
        config={config}
        visible={loginOpen}
        login={loginState}
        onClose={() => setLoginOpen(false)}
        onLoggedIn={() => {
          setLoginOpen(false);
          // The sheet may have saved the password for phone unlock.
          onPhoneLoginChange?.();
          void refresh();
        }}
      />
    </ScrollView>
  );
}
