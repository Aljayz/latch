import {
  ArrowLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Fingerprint,
  Info,
  KeyRound,
  Link2,
  LogOut,
  RefreshCw,
  Server,
  ShieldCheck,
  Smartphone,
  Terminal,
} from 'lucide-react-native';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { describeError, fetchHealth, fetchStatus } from '../api/hostClient';
import { ActionButton } from '../components/ActionButton';
import { SettingRow } from '../components/settings/SettingRow';
import { SettingSection } from '../components/settings/SettingSection';
import { SettingSheet } from '../components/settings/SettingSheet';
import { SettingToggleRow } from '../components/settings/SettingToggleRow';
import {
  isTailnetAvailable,
  signOutNode,
  startNode,
  stopNode,
  useNodeStatus,
} from '../network/tailnetNode';
import { signInWithSheet, useCloseLoginSheetOnConnect } from '../network/tailnetLogin';
import { nodeView } from '../network/tailnetView';
import { hasDeviceLock, requireDeviceUnlock } from '../security/deviceAuth';
import { resolveLockOn } from '../security/lockView';
import { loadAdminAlerts, saveAdminAlerts } from '../storage/adminAlerts';
import { clearAdminKey, loadAdminKey, saveAdminKey } from '../storage/adminKey';
import { clearHostConfig, saveHostConfig } from '../storage/credentials';
import { loadAppLock, saveAppLock } from '../storage/appLock';
import { clearPhoneKey, loadPhoneKey } from '../storage/phoneKey';
import { colors } from '../theme/colors';
import type { HostConfig } from '../types';
import { APP_VERSION, IS_BETA } from '../update/channel';

const FIELD_CLASS =
  'mt-2 rounded-2xl border border-ink-700 bg-ink-900 px-4 py-3.5 text-sm text-fog-100';

/** The field shows only the host. The https:// part is fixed in front of it. */
function stripScheme(value: string): string {
  return value
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/\/+$/, '');
}

type Props = {
  initial: HostConfig | null;
  onSaved: (config: HostConfig) => void;
  onCancel?: () => void;
  onUnpaired?: () => void;
  /** Open the machine list, to point Latch at another laptop. */
  onSwitchHost?: () => void;
  /** The tailnet session is gone, so the app must go back to the sign-in screen. */
  onTailnetSignedOut?: () => void;
  onCheckForUpdates?: () => void;
  checkingForUpdates?: boolean;
  updateNote?: string | null;
  /** The saved phone login changed, so the lock gate must read it again. */
  onPhoneLoginChange?: () => void;
  /** The app lock choice changed, so the gate in App.tsx must read it again. */
  onAppLockChange?: () => void;
};

/**
 * Settings, in a few short cards: the host, the tailnet, this phone, and about.
 * The host form and the laptop setup steps sit behind their own rows, so the
 * screen stays short.
 */
export function SettingsScreen({
  initial,
  onSaved,
  onCancel,
  onUnpaired,
  onSwitchHost,
  onTailnetSignedOut,
  onCheckForUpdates,
  checkingForUpdates = false,
  updateNote,
  onPhoneLoginChange,
  onAppLockChange,
}: Props) {
  const insets = useSafeAreaInsets();

  const [host, setHost] = useState(stripScheme(initial?.baseUrl ?? ''));
  const [token, setToken] = useState(initial?.token ?? '');
  const [label, setLabel] = useState(initial?.label ?? '');
  const [showToken, setShowToken] = useState(false);
  const [sheet, setSheet] = useState<'details' | 'guide' | 'admin' | null>(null);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** True when this phone holds the laptop password for phone unlock. */
  const [hasSavedLogin, setHasSavedLogin] = useState(false);
  /** The saved app lock choice. Null means this phone never chose. */
  const [lockPref, setLockPref] = useState<boolean | null>(null);
  const [savingLock, setSavingLock] = useState(false);
  const lockOn = resolveLockOn(lockPref, hasSavedLogin);
  /** True when this phone shows sudo requests from the laptop. */
  const [adminAlerts, setAdminAlerts] = useState(true);
  /** The laptop's own flag, for the row's note. Null until it answers. */
  const [adminEnabled, setAdminEnabled] = useState<boolean | null>(null);
  /** True when this phone holds the sudo password an allow sends. */
  const [adminKeySaved, setAdminKeySaved] = useState(false);
  const [adminPassword, setAdminPassword] = useState('');
  const [showAdminPassword, setShowAdminPassword] = useState(false);
  const [savingAdminKey, setSavingAdminKey] = useState(false);
  const [removingLogin, setRemovingLogin] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [nodeBusy, setNodeBusy] = useState(false);
  /** A link that Tailscale made after the sheet closed, shown, not reopened. */
  const [freshLink, setFreshLink] = useState('');

  useEffect(() => {
    let active = true;
    loadPhoneKey()
      .then((key) => {
        if (active) {
          setHasSavedLogin(key !== null);
        }
      })
      .catch(() => undefined);
    loadAppLock()
      .then((pref) => {
        if (active) {
          setLockPref(pref);
        }
      })
      .catch(() => undefined);
    loadAdminAlerts()
      .then((on) => {
        if (active) {
          setAdminAlerts(on);
        }
      })
      .catch(() => undefined);
    loadAdminKey()
      .then((key) => {
        if (active) {
          setAdminKeySaved(key !== null);
        }
      })
      .catch(() => undefined);
    if (initial) {
      fetchHealth(initial, 4000)
        .then((health) => {
          if (active) {
            setAdminEnabled(health.adminEnabled === true);
          }
        })
        .catch(() => undefined);
    }
    return () => {
      active = false;
    };
  }, [initial]);

  const supported = isTailnetAvailable();
  const [status, refreshNode] = useNodeStatus();
  const view = nodeView(status);
  const nodeConnected = supported && status.state === 'connected';
  useCloseLoginSheetOnConnect(nodeConnected);

  const hostName = initial?.label?.trim() || stripScheme(initial?.baseUrl ?? '') || 'No host yet';

  const save = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await saveHostConfig({ baseUrl: `https://${stripScheme(host)}`, token, label });
      onSaved(next);
      setSheet(null);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setTesting(true);
    setError(null);
    setNotice(null);
    try {
      const next = await saveHostConfig({ baseUrl: `https://${stripScheme(host)}`, token, label });
      const status = await fetchStatus(next);
      const capacity = status.battery.capacity;
      setNotice(capacity != null ? `Connected. Battery at ${capacity}%.` : 'Connected to the host.');
    } catch (err) {
      setError(describeError(err));
    } finally {
      setTesting(false);
    }
  };

  const unpair = () => {
    Alert.alert('Unpair this host?', 'The saved URL and token are erased from this device.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Unpair',
        style: 'destructive',
        onPress: async () => {
          await clearHostConfig();
          onUnpaired?.();
        },
      },
    ]);
  };

  /** Save the sudo password on this phone. The laptop keeps no copy. */
  const saveAdminPassword = async () => {
    setError(null);
    setNotice(null);
    if (!adminPassword) {
      setError('Type the sudo password first.');
      return;
    }
    const check = await requireDeviceUnlock('Save the admin password');
    if (!check.ok) {
      if (!check.cancelled) {
        setError(check.message);
      }
      return;
    }
    setSavingAdminKey(true);
    try {
      await saveAdminKey(adminPassword);
      setAdminKeySaved(true);
      setAdminPassword('');
      setShowAdminPassword(false);
      setSheet(null);
      setNotice('The sudo password is saved on this phone. The laptop keeps no copy.');
    } catch {
      setError('This phone could not save the sudo password.');
    } finally {
      setSavingAdminKey(false);
    }
  };

  const removeAdminPassword = async () => {
    setError(null);
    setNotice(null);
    setSavingAdminKey(true);
    try {
      await clearAdminKey();
      setAdminKeySaved(false);
      setAdminPassword('');
      setSheet(null);
      setNotice('The sudo password is gone from this phone.');
    } catch {
      setError('This phone could not remove the sudo password.');
    } finally {
      setSavingAdminKey(false);
    }
  };

  /** Show or hide admin requests on this phone. The laptop keeps its own flag. */
  const setShowAdmin = async (next: boolean) => {
    setError(null);
    setNotice(null);
    try {
      await saveAdminAlerts(next);
      setAdminAlerts(next);
      setNotice(
        next
          ? 'Admin requests from the laptop show on this phone.'
          : 'Admin requests are hidden on this phone.',
      );
    } catch {
      setError('This phone could not save the admin approval setting.');
    }
  };

  /**
   * Turn the app lock on or off. Both directions ask for the phone unlock, so
   * someone holding an open phone cannot remove the lock.
   */
  const setAppLock = async (next: boolean) => {
    setError(null);
    setNotice(null);
    setSavingLock(true);
    try {
      if (next && !(await hasDeviceLock())) {
        setError(
          'Set a screen lock on this phone first (PIN, pattern, password or fingerprint).',
        );
        return;
      }
      const check = await requireDeviceUnlock(
        next ? 'Turn on the app lock' : 'Turn off the app lock',
      );
      if (!check.ok) {
        // A cancel says nothing. A failure says what went wrong.
        if (!check.cancelled) {
          setError(check.message);
        }
        return;
      }
      await saveAppLock(next);
      setLockPref(next);
      // The gate in App.tsx holds the old choice, so tell it now.
      onAppLockChange?.();
      setNotice(
        next
          ? 'App lock is on. Latch asks for your phone unlock when it opens.'
          : 'App lock is off. Latch opens without a phone prompt.',
      );
    } catch {
      setError('This phone could not change the app lock setting.');
    } finally {
      setSavingLock(false);
    }
  };

  /** Forget the laptop password that Phone unlock uses. It lives on this phone only. */
  const removeSavedLogin = () => {
    Alert.alert(
      'Remove the saved login?',
      'Latch forgets the laptop password on this phone. The app lock keeps its own setting, so it does not change. You can log in with the password again and save it later.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            setRemovingLogin(true);
            setError(null);
            setNotice(null);
            try {
              // A phone that never chose keeps the lock it has now, instead of
              // losing it when the saved login goes away.
              if (lockPref === null && lockOn) {
                await saveAppLock(true);
                setLockPref(true);
              }
              await clearPhoneKey();
              setHasSavedLogin(false);
              // The gate in App.tsx reads the saved login, so tell it now.
              onPhoneLoginChange?.();
              setNotice('Saved login removed from this phone.');
            } catch {
              setError('This phone could not remove the saved login.');
            } finally {
              setRemovingLogin(false);
            }
          },
        },
      ],
    );
  };

  const signIn = useCallback(async () => {
    setNodeBusy(true);
    setError(null);
    setNotice(null);
    setFreshLink('');
    try {
      const outcome = await signInWithSheet();
      refreshNode();
      if (!outcome.connected) {
        // The sheet opened once. A newer link is shown here, not opened again.
        setFreshLink(outcome.freshURL);
        setError('Tailscale did not confirm the sign-in. Try Sign in again.');
        return;
      }
      setNotice('Signed in to Tailscale.');
    } catch (err) {
      setError(describeError(err));
    } finally {
      setNodeBusy(false);
    }
  }, [refreshNode]);

  const runNode = useCallback(
    async (on: boolean) => {
      setNodeBusy(true);
      setError(null);
      setNotice(null);
      try {
        await (on ? startNode() : stopNode());
        refreshNode();
        setNotice(
          on
            ? 'The node is on. It stays on after you close Latch.'
            : 'The node is off. Your sign-in is kept, so the next start needs no login.',
        );
      } catch (err) {
        setError(describeError(err));
      } finally {
        setNodeBusy(false);
      }
    },
    [refreshNode],
  );

  const confirmSignOut = () => {
    Alert.alert(
      'Sign out of the tailnet?',
      'Signing out will disconnect your embedded Tailnet session and return you to the sign-in screen.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Sign Out',
          style: 'destructive',
          onPress: async () => {
            setSigningOut(true);
            setError(null);
            setNotice(null);
            try {
              await signOutNode();
              setSheet(null);
              onTailnetSignedOut?.();
            } catch (err) {
              setError(describeError(err));
            } finally {
              setSigningOut(false);
            }
          },
        },
      ],
    );
  };

  const statusDot = (
    <View className="flex-row items-center">
      <View
        className={`h-2 w-2 rounded-full ${
          nodeBusy ? 'bg-amber-400' : nodeConnected ? 'bg-mint-400' : 'bg-fog-500'
        }`}
      />
      <Text className="ml-1.5 text-[13px] text-fog-500">
        {nodeBusy ? 'Working' : view.label}
      </Text>
    </View>
  );

  return (
    <View className="flex-1 bg-ink-950">
      <ScrollView
        className="flex-1"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 8,
          paddingBottom: insets.bottom + 24,
        }}
        keyboardShouldPersistTaps="handled"
      >
        <View className="flex-row items-center">
          {onCancel ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Back to dashboard"
              onPress={onCancel}
              className="mr-3 h-10 w-10 items-center justify-center rounded-2xl border border-ink-700 bg-ink-900"
            >
              <ArrowLeft size={18} color={colors.fog300} />
            </Pressable>
          ) : null}
          <Text
            accessibilityRole="header"
            className="text-[11px] uppercase tracking-[4px] text-fog-500"
          >
            Settings
          </Text>
        </View>

        <Text
          numberOfLines={1}
          ellipsizeMode="tail"
          className="mt-3 text-3xl font-semibold text-fog-100"
        >
          {hostName}
        </Text>
        <Text
          numberOfLines={1}
          ellipsizeMode="tail"
          className="mt-1 font-mono text-[11px] text-fog-500"
        >
          {stripScheme(initial?.baseUrl ?? '') || 'No host saved'}
        </Text>

        {/* 1. The host */}
        <SettingSection title="Host">
          <SettingRow
            icon={<Server size={18} color={colors.fog400} />}
            title={hostName}
            subtitle="The laptop Latch controls"
            accessory={statusDot}
          />
          <SettingRow
            icon={<RefreshCw size={18} color={colors.fog400} />}
            title="Switch host"
            subtitle="Pick another laptop in your tailnet"
            onPress={onSwitchHost}
            disabled={!onSwitchHost}
          />
          <SettingRow
            icon={<KeyRound size={18} color={colors.fog400} />}
            title="Connection details"
            subtitle="Address, token and test"
            onPress={() => {
              setError(null);
              setNotice(null);
              setSheet('details');
            }}
          />
        </SettingSection>

        {error ? (
          <Text accessibilityLiveRegion="polite" className="mt-3 px-1 text-[13px] text-rose-400">
            {error}
          </Text>
        ) : null}
        {notice ? (
          <Text accessibilityLiveRegion="polite" className="mt-3 px-1 text-[13px] text-mint-300">
            {notice}
          </Text>
        ) : null}
        {freshLink ? (
          <Text selectable className="mt-3 px-1 font-mono text-[11px] text-fog-300">
            {`New Tailscale link: ${freshLink}`}
          </Text>
        ) : null}

        {/* 2. The embedded tailnet */}
        <SettingSection
          title="Embedded tailnet"
          footer={
            <Text className="text-[11px] leading-4 text-fog-500">
              Tailscale runs inside Latch. Keep the Tailscale app off, so only one node runs for
              this phone.
            </Text>
          }
        >
          <SettingRow
            icon={<ShieldCheck size={18} color={colors.fog400} />}
            title="Node"
            subtitle={
              !supported
                ? 'This build has no embedded tailnet.'
                : nodeConnected
                  ? `${status.hostname || 'latch-phone'} · ${status.selfIP || 'no address'}`
                  : 'Sign in once, then the node stays signed in.'
            }
            accessory={supported ? statusDot : undefined}
          />
          {supported && view.showSignIn ? (
            <SettingRow
              icon={<Link2 size={18} color={colors.fog400} />}
              title="Sign in to Tailscale"
              subtitle="Opens the Tailscale page in your browser"
              onPress={() => void signIn()}
              busy={nodeBusy}
            />
          ) : null}
          {supported && !view.showSignIn ? (
            <SettingToggleRow
              icon={<ShieldCheck size={18} color={colors.fog400} />}
              title="Node on"
              subtitle="Keeps the phone reachable after you close Latch"
              value={view.on}
              busy={nodeBusy}
              onValueChange={(next) => void runNode(next)}
            />
          ) : null}
          {supported && view.showSignOut ? (
            <View className="px-4 pb-4 pt-4">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Sign Out of Tailnet"
                accessibilityState={{ disabled: signingOut, busy: signingOut }}
                disabled={signingOut}
                onPress={confirmSignOut}
                android_ripple={{ color: '#3A1E22' }}
                className="min-h-[48px] flex-row items-center justify-center rounded-xl border border-rose-400 bg-rose-400/10 px-4"
              >
                {signingOut ? (
                  <ActivityIndicator color={colors.rose400} />
                ) : (
                  <>
                    <LogOut size={18} color={colors.rose400} />
                    <Text className="ml-2 text-[15px] font-semibold text-rose-400">
                      Sign Out of Tailnet
                    </Text>
                  </>
                )}
              </Pressable>
            </View>
          ) : null}
        </SettingSection>

        {/* 3. This phone and the host pairing */}
        <SettingSection
          title="This phone"
          footer={
            <Text className="text-[11px] leading-4 text-fog-500">
              The app lock asks for your phone unlock each time Latch opens. It uses the screen
              lock of this phone, not a Latch password.
            </Text>
          }
        >
          <SettingToggleRow
            icon={<Fingerprint size={18} color={colors.fog400} />}
            title="App lock"
            subtitle="Ask for your phone unlock each time Latch opens"
            value={lockOn}
            busy={savingLock}
            onValueChange={(next) => void setAppLock(next)}
          />
          <SettingToggleRow
            icon={<ShieldCheck size={18} color={colors.fog400} />}
            title="Admin approval"
            subtitle={
              adminEnabled === false
                ? 'Off on the laptop. Set LATCH_ALLOW_ADMIN=1 there to allow sudo requests.'
                : adminEnabled === null
                  ? 'Shows sudo requests from the laptop'
                  : 'Shows sudo requests from the laptop on this phone'
            }
            value={adminAlerts}
            onValueChange={(next) => void setShowAdmin(next)}
          />
          <SettingRow
            icon={<KeyRound size={18} color={colors.fog400} />}
            title="sudo password"
            subtitle={
              adminKeySaved
                ? 'Saved on this phone. The laptop keeps no copy.'
                : 'Needed before an allow can reach the laptop'
            }
            onPress={() => setSheet('admin')}
            accessibilityLabel="Open the sudo password"
          />
          {hasSavedLogin ? (
            <SettingRow
              icon={<Smartphone size={18} color={colors.fog400} />}
              title="Remove the saved login"
              subtitle="Forgets the laptop password on this phone"
              onPress={removeSavedLogin}
              busy={removingLogin}
              destructive
              accessibilityLabel="Remove the saved login"
            />
          ) : null}
          <SettingRow
            icon={<Server size={18} color={colors.fog400} />}
            title="Unpair this host"
            subtitle="Erases the saved address and token"
            onPress={unpair}
            destructive
          />
        </SettingSection>

        {/* 4. About */}
        <SettingSection title="About">
          <SettingRow
            icon={<Info size={18} color={colors.fog400} />}
            title={`Latch ${APP_VERSION}`}
            subtitle={
              IS_BETA
                ? 'Beta build. Install a new APK by hand.'
                : checkingForUpdates
                  ? 'Looking for a newer release…'
                  : 'Stable build. Tap to look for a newer release.'
            }
            onPress={!IS_BETA && onCheckForUpdates ? onCheckForUpdates : undefined}
            disabled={checkingForUpdates}
            busy={!IS_BETA && checkingForUpdates}
            value={IS_BETA ? 'Beta' : undefined}
          />
          <SettingRow
            icon={<Terminal size={18} color={colors.fog400} />}
            title="Set up the host laptop"
            subtitle="Tailscale, the daemon and the token"
            onPress={() => setSheet('guide')}
          />
        </SettingSection>

        {updateNote ? (
          <Text className="mt-3 px-1 text-[13px] text-fog-400">{updateNote}</Text>
        ) : null}
      </ScrollView>

      <SettingSheet
        visible={sheet === 'details'}
        title="Connection details"
        onClose={() => setSheet(null)}
      >
        <Text className="text-[13px] leading-5 text-fog-400">
          The token is kept in the Android Keystore. Save tests the host before it replaces a
          working setup.
        </Text>

        <Text className="mt-5 text-[11px] uppercase tracking-[2px] text-fog-500">Name</Text>
        <TextInput
          value={label}
          onChangeText={setLabel}
          placeholder="Mint host"
          placeholderTextColor={colors.fog500}
          className={FIELD_CLASS}
        />

        <Text className="mt-4 text-[11px] uppercase tracking-[2px] text-fog-500">Host</Text>
        <View className="mt-2 flex-row items-center rounded-2xl border border-ink-700 bg-ink-900 pl-4">
          <Text className="py-3.5 font-mono text-sm text-fog-500">https://</Text>
          <TextInput
            value={host}
            onChangeText={(value) => setHost(stripScheme(value))}
            placeholder="mint.tailnet.ts.net"
            placeholderTextColor={colors.fog500}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            inputMode="url"
            className="flex-1 py-3.5 font-mono text-sm text-fog-100"
          />
        </View>
        <Text className="mt-1.5 text-xs text-fog-500">The host name only. https:// is fixed.</Text>

        <Text className="mt-4 text-[11px] uppercase tracking-[2px] text-fog-500">Token</Text>
        <View className="mt-2 flex-row items-center rounded-2xl border border-ink-700 bg-ink-900 pr-2">
          <TextInput
            value={token}
            onChangeText={setToken}
            placeholder="token from the host env file"
            placeholderTextColor={colors.fog500}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry={!showToken}
            className="flex-1 px-4 py-3.5 font-mono text-sm text-fog-100"
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={showToken ? 'Hide token' : 'Show token'}
            onPress={() => setShowToken((value) => !value)}
            className="h-10 w-10 items-center justify-center"
          >
            {showToken ? (
              <EyeOff size={18} color={colors.fog400} />
            ) : (
              <Eye size={18} color={colors.fog400} />
            )}
          </Pressable>
        </View>

        <View className="mt-5">
          <ActionButton label="Save" onPress={() => void save()} loading={busy} />
        </View>
        <View className="mt-3">
          <ActionButton
            label={testing ? 'Testing…' : 'Test connection'}
            onPress={() => void test()}
            variant="ghost"
            loading={testing}
          />
        </View>
      </SettingSheet>

      <SettingSheet
        visible={sheet === 'admin'}
        title="sudo password"
        onClose={() => setSheet(null)}
      >
        <Text className="text-[13px] leading-5 text-fog-400">
          Latch sends this password to the laptop only after you allow a command on the phone. It
          stays in the Android Keystore, and the laptop keeps no copy.
        </Text>

        <Text className="mt-4 text-[11px] uppercase tracking-[2px] text-fog-500">Password</Text>
        <View className="mt-2 flex-row items-center rounded-2xl border border-ink-700 bg-ink-900 pr-2">
          <TextInput
            value={adminPassword}
            onChangeText={setAdminPassword}
            placeholder={adminKeySaved ? 'saved. Type to replace it' : 'the password sudo asks for'}
            placeholderTextColor={colors.fog500}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry={!showAdminPassword}
            className="flex-1 px-4 py-3.5 text-sm text-fog-100"
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={showAdminPassword ? 'Hide the password' : 'Show the password'}
            onPress={() => setShowAdminPassword((value) => !value)}
            className="h-10 w-10 items-center justify-center"
          >
            {showAdminPassword ? (
              <EyeOff size={18} color={colors.fog400} />
            ) : (
              <Eye size={18} color={colors.fog400} />
            )}
          </Pressable>
        </View>

        <View className="mt-5">
          <ActionButton
            label="Save"
            onPress={() => void saveAdminPassword()}
            loading={savingAdminKey}
            disabled={savingAdminKey}
          />
        </View>
        {adminKeySaved ? (
          <View className="mt-3">
            <ActionButton
              label="Remove the saved password"
              onPress={() => void removeAdminPassword()}
              variant="ghost"
              disabled={savingAdminKey}
            />
          </View>
        ) : null}
      </SettingSheet>

      <SettingSheet
        visible={sheet === 'guide'}
        title="Set up the host laptop"
        onClose={() => setSheet(null)}
      >
        <Text className="text-sm leading-5 text-fog-300">
          1. Install Tailscale on the laptop and sign in to the same tailnet.
        </Text>
        <Text className="mt-2 rounded-xl bg-ink-800 p-3 font-mono text-[11px] leading-4 text-fog-300">
          https://tailscale.com/download/linux
        </Text>

        <Text className="mt-4 text-sm leading-5 text-fog-300">
          2. Start the daemon on 127.0.0.1:8765 and keep HTTPS Serve running. Serve needs root, so
          use sudo once.
        </Text>
        <Text className="mt-2 rounded-xl bg-ink-800 p-3 font-mono text-[11px] leading-4 text-fog-300">
          {'sudo tailscale serve --bg --https=443 \\\n  http://127.0.0.1:8765'}
        </Text>

        <Text className="mt-4 text-sm leading-5 text-fog-300">
          3. Copy the token from the host env file, then paste it under Connection details.
        </Text>
        <Text className="mt-2 rounded-xl bg-ink-800 p-3 font-mono text-[11px] leading-4 text-fog-300">
          ~/.config/host-control/env
        </Text>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open connection details"
          onPress={() => setSheet('details')}
          className="mt-5 min-h-[48px] flex-row items-center justify-center rounded-xl bg-mint-400 px-4"
        >
          <Text className="text-[15px] font-semibold text-ink-950">Open connection details</Text>
          <View className="ml-1">
            <ChevronRight size={18} color={colors.ink950} />
          </View>
        </Pressable>
      </SettingSheet>
    </View>
  );
}
