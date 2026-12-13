import type { ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  View,
} from 'react-native';
import {
  BatteryCharging,
  Gauge,
  Keyboard,
  Palette,
  Plug,
  RefreshCw,
  Thermometer,
  Zap,
} from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';

import { applyTuning, describeError, fetchTuning } from '../api/hostClient';
import { ActionButton } from '../components/ActionButton';
import { Card } from '../components/Card';
import { Chips } from '../components/Chips';
import { Segmented, type SegmentOption } from '../components/Segmented';
import { StatusToast, type ToastMessage } from '../components/StatusToast';
import {
  effectLabel,
  formatColor,
  formatRpm,
  keyAction,
  modeHint,
  modeLabel,
} from '../tuning/format';
import type { HostConfig, TuningAction, TuningStatus } from '../types';

const POLL_MS = 12_000;

/** The busy mark stays this long, so a fast change does not blink. */
const MIN_BUSY_MS = 300;

function atLeast(value: number | null, suffix: string): string {
  return value == null ? '—' : `${value}${suffix}`;
}

function chargeOptions(limit: number | null): SegmentOption[] {
  const picks = [60, 80, 90, 100];
  if (limit != null && !picks.includes(limit)) {
    picks.push(limit);
  }
  return picks
    .sort((a, b) => a - b)
    .map((value) => ({ value: String(value), label: `${value}%` }));
}

function cpuOptions(min: number | null, max: number | null): SegmentOption[] {
  const picks = [75, 85, 95].filter(
    (value) => (min == null || value >= min) && (max == null || value <= max),
  );
  return [
    { value: 'default', label: 'Auto' },
    ...picks.map((value) => ({ value: String(value), label: `${value}°` })),
  ];
}

function SectionTitle({ icon, title }: { icon: ReactNode; title: string }) {
  return (
    <View className="flex-row items-center">
      {icon}
      <Text className="ml-2 text-[11px] uppercase tracking-[2px] text-fog-500">{title}</Text>
    </View>
  );
}

type Props = {
  config: HostConfig;
};

/**
 * Boreas owns the ASUS hardware. This screen reads its state and sends one
 * fixed command per tap, then shows the state the host reads back. A control
 * that this laptop does not support stays hidden.
 */
export function TuningScreen({ config }: Props) {
  const [status, setStatus] = useState<TuningStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  /** True while a change is on its way. A second tap is dropped at once. */
  const inFlight = useRef(false);

  const dismissToast = useCallback(() => setToast(null), []);

  const load = useCallback(
    async (spinner = false) => {
      if (spinner) {
        setRefreshing(true);
      }
      try {
        setStatus(await fetchTuning(config));
        setError(null);
        setUpdatedAt(new Date());
      } catch (err) {
        setError(describeError(err));
      } finally {
        if (spinner) {
          setRefreshing(false);
        }
      }
    },
    [config],
  );

  useEffect(() => {
    load();
    const timer = setInterval(() => load(), POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  const change = useCallback(
    async (key: string, action: TuningAction, value: string | number) => {
      // One change at a time: a second tap while the first is on its way does
      // nothing, so the laptop never gets the same command twice.
      if (inFlight.current) {
        return;
      }
      inFlight.current = true;
      setPending(key);
      setToast(null);
      const startedAt = Date.now();
      try {
        setStatus(await applyTuning(config, action, value));
        setUpdatedAt(new Date());
        setToast({ tone: 'success', text: 'Changes applied' });
      } catch (err) {
        setToast({ tone: 'error', text: describeError(err) });
        void load();
      } finally {
        // Keep the busy mark up for a moment, then always hand the controls back.
        const left = MIN_BUSY_MS - (Date.now() - startedAt);
        if (left > 0) {
          await new Promise((resolve) => setTimeout(resolve, left));
        }
        inFlight.current = false;
        setPending(null);
      }
    },
    [config, load],
  );

  const capabilities = status?.available ? status.capabilities : null;
  const profile = status?.profile ?? null;
  const now = updatedAt?.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  return (
    <>
    <ScrollView
      className="flex-1 bg-ink-950"
      contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 140 }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => load(true)}
          tintColor="#59E0B0"
        />
      }
    >
      <View className="flex-row items-start justify-between">
        <View>
          <Text className="text-[11px] uppercase tracking-[4px] text-fog-500">Latch</Text>
          <Text className="mt-1 text-2xl font-semibold text-fog-100">Tuning</Text>
        </View>
        {status?.available ? (
          <View className="flex-row items-center rounded-full border border-ink-700 bg-ink-900 px-3 py-1.5">
            {status.ac ? (
              <Plug size={12} color="#8A94A6" />
            ) : (
              <BatteryCharging size={12} color="#F2C14E" />
            )}
            <Text className="ml-1.5 text-xs text-fog-300">
              {status.ac ? 'On AC' : 'On battery'}
            </Text>
          </View>
        ) : null}
      </View>

      <Text className="mt-2 text-sm leading-5 text-fog-400">
        Performance and keyboard lighting on {config.label}, through the Boreas daemon.
      </Text>

      {/* A fixed slot: the busy mark comes and goes without moving the cards. */}
      <View className="mt-2 h-5 flex-row items-center">
        {pending ? (
          <>
            <ActivityIndicator size="small" color="#59E0B0" />
            <Text className="ml-2 text-xs text-mint-400">Applying…</Text>
          </>
        ) : null}
      </View>

      {error ? (
        <View className="mt-4 flex-row items-start rounded-2xl border border-ink-700 bg-ink-900 p-4">
          <Text className="ml-0 flex-1 text-sm text-fog-300">{error}</Text>
        </View>
      ) : null}

      {!status ? (
        <View className="mt-16 items-center">
          <ActivityIndicator color="#59E0B0" />
          <Text className="mt-3 text-xs text-fog-500">Reading Boreas</Text>
        </View>
      ) : !status.available ? (
        <Card className="mt-5">
          <Text className="text-base font-semibold text-fog-100">
            {status.supported && !status.installed
              ? 'Boreas is not installed'
              : 'Boreas is not available'}
          </Text>
          <Text className="mt-2 text-sm leading-5 text-fog-300">
            {status.reason || 'The host has no Boreas daemon.'}
          </Text>
          <Text className="mt-4 text-sm leading-5 text-fog-300">
            {status.supported && !status.installed
              ? 'The laptop has the ASUS interface, but the Boreas command or daemon is missing. Install Boreas on the laptop, then check again:'
              : 'On the laptop, check that Boreas runs and that its command answers:'}
          </Text>
          <Text className="mt-2 rounded-xl bg-ink-800 p-3 font-mono text-[11px] leading-4 text-fog-300">
            boreasctl status
          </Text>
          <Text className="mt-2 rounded-xl bg-ink-800 p-3 font-mono text-[11px] leading-4 text-fog-300">
            systemctl status boreasd
          </Text>
          <Text className="mt-3 text-xs text-fog-500">
            Boreas is optional. Lock, power and the rest of Latch keep working without it.
          </Text>
          <View className="mt-4">
            <ActionButton
              label="Check again"
              onPress={() => load(true)}
              loading={refreshing}
              variant="ghost"
              icon={<RefreshCw size={16} color="#F2F5F9" />}
            />
          </View>
        </Card>
      ) : (
        <>
          {capabilities?.modes && status.modes.length > 0 ? (
            <Card className="mt-5">
              <View className="flex-row items-center justify-between">
                <SectionTitle icon={<Gauge size={14} color="#8A94A6" />} title="Performance" />
                <Text className="text-xs font-semibold text-mint-400">
                  {modeLabel(profile)}
                </Text>
              </View>
              <Segmented
                options={status.modes.map((mode) => ({
                  value: mode.name.toLowerCase(),
                  label: modeLabel(mode.name),
                }))}
                value={profile?.toLowerCase() ?? null}
                onChange={(value) => change('mode', 'mode', value)}
                disabled={pending !== null}
              />
              <Text className="mt-3 text-sm leading-5 text-fog-400">
                {modeHint(status, profile)}
              </Text>
              {status.auto.onAc || status.auto.onBattery ? (
                <View className="mt-4 flex-row items-center border-t border-ink-700 pt-3">
                  <Zap size={12} color="#8A94A6" />
                  <Text className="ml-2 flex-1 text-xs leading-5 text-fog-500">
                    Boreas picks {modeLabel(status.auto.onBattery)} on battery and{' '}
                    {modeLabel(status.auto.onAc)} on AC. A manual choice lasts until the next
                    plug or unplug.
                  </Text>
                </View>
              ) : null}
            </Card>
          ) : null}

          {status.temps.cpu != null || status.temps.gpu != null || status.fans.cpu != null ? (
            <Card className="mt-4">
              <SectionTitle icon={<Thermometer size={14} color="#8A94A6" />} title="Thermals" />
              <View className="mt-4 flex-row">
                <View className="flex-1">
                  <Text className="text-[11px] uppercase tracking-[2px] text-fog-500">CPU</Text>
                  <Text className="mt-1 font-mono text-3xl text-fog-100">
                    {atLeast(status.temps.cpu, '°')}
                  </Text>
                  <Text className="mt-1 text-xs text-fog-400">
                    {formatRpm(status.fans.cpu)} rpm fan
                  </Text>
                </View>
                <View className="mx-3 w-px bg-ink-700" />
                <View className="flex-1">
                  <Text className="text-[11px] uppercase tracking-[2px] text-fog-500">GPU</Text>
                  <Text className="mt-1 font-mono text-3xl text-fog-100">
                    {atLeast(status.temps.gpu, '°')}
                  </Text>
                  <Text className="mt-1 text-xs text-fog-400">
                    {formatRpm(status.fans.gpu)} rpm fan
                  </Text>
                </View>
              </View>
              {status.tempPeak != null ? (
                <Text className="mt-4 text-xs text-fog-500">
                  Peak {status.tempPeak}° since Boreas started.
                </Text>
              ) : null}
              {capabilities?.fanCurves && status.fanCurves.length > 0 ? (
                <Text className="mt-1 text-xs text-fog-500">
                  Fan curves: {status.fanCurves.map((name) => name.toUpperCase()).join(', ')}
                </Text>
              ) : null}
            </Card>
          ) : null}

          {capabilities?.cpuTempTarget ? (
            <Card className="mt-4">
              <SectionTitle icon={<Thermometer size={14} color="#8A94A6" />} title="CPU limit" />
              <Text className="mt-2 text-sm leading-5 text-fog-400">
                Boreas keeps the CPU under this temperature when the laptop can. Auto leaves the
                control off.
              </Text>
              <Segmented
                options={cpuOptions(status.cpuTemp.min, status.cpuTemp.max)}
                value={status.cpuTemp.target == null ? 'default' : String(status.cpuTemp.target)}
                onChange={(value) =>
                  change('cpuTemp', 'cpuTemp', value === 'default' ? 'default' : Number(value))
                }
                disabled={pending !== null}
              />
            </Card>
          ) : null}

          {capabilities?.keyboardBacklight ? (
            <Card className="mt-4">
              <SectionTitle icon={<Keyboard size={14} color="#8A94A6" />} title="Keyboard" />
              <Segmented
                options={Array.from({ length: status.keyboard.max + 1 }, (_, level) => ({
                  value: String(level),
                  label: level === 0 ? 'Off' : String(level),
                }))}
                value={String(status.keyboard.brightness ?? 0)}
                onChange={(value) => change('keyboard', 'keyboard', Number(value))}
                disabled={pending !== null}
              />
              {capabilities.aura && status.aura.device ? (
                <View className="mt-4 flex-row items-center justify-between border-t border-ink-700 pt-4">
                  <View className="flex-row items-center">
                    <Palette size={14} color="#8A94A6" />
                    <Text className="ml-2 text-sm text-fog-300">Effect</Text>
                  </View>
                  <View className="flex-row items-center">
                    {status.aura.color ? (
                      <View
                        className="mr-2 h-3 w-3 rounded-full border border-ink-700"
                        style={{ backgroundColor: formatColor(status.aura.color) }}
                      />
                    ) : null}
                    <Text className="text-sm text-fog-100">
                      {status.aura.mode ? effectLabel(status.aura.mode) : 'Off'}
                    </Text>
                  </View>
                </View>
              ) : null}
              {capabilities.aura && status.aura.device && status.aura.modes.length > 0 ? (
                <Chips
                  options={status.aura.modes.map((name) => ({
                    value: name.toLowerCase(),
                    label: effectLabel(name.toLowerCase()),
                  }))}
                  value={status.aura.mode?.toLowerCase() ?? null}
                  onChange={(value) => change('auraEffect', 'auraEffect', value)}
                  disabled={pending !== null}
                />
              ) : null}
              {capabilities.auraSpeed && status.aura.device ? (
                <>
                  <Text className="mt-3 text-[11px] uppercase tracking-[2px] text-fog-500">
                    Speed
                  </Text>
                  <Segmented
                    options={[
                      { value: 'slow', label: 'Slow' },
                      { value: 'normal', label: 'Normal' },
                      { value: 'fast', label: 'Fast' },
                    ]}
                    value={status.aura.speed?.toLowerCase() ?? null}
                    onChange={(value) => change('auraSpeed', 'auraSpeed', value)}
                    disabled={pending !== null}
                  />
                  <Text className="mt-3 text-xs leading-5 text-fog-500">
                    Speed changes how fast the current effect moves. The colors come from the
                    Boreas app.
                  </Text>
                </>
              ) : null}
            </Card>
          ) : null}

          {capabilities?.keyActions ? (
            <Card className="mt-4">
              <SectionTitle icon={<Keyboard size={14} color="#8A94A6" />} title="Keys" />
              <Text className="mt-2 text-sm leading-5 text-fog-400">
                The two keys on the keyboard that Boreas listens for. A mode change here follows
                the same keys as the laptop.
              </Text>
              <Text className="mt-4 text-[11px] uppercase tracking-[2px] text-fog-500">ROG key</Text>
              <Segmented
                options={[
                  { value: 'open', label: 'Boreas' },
                  { value: 'next', label: 'Next mode' },
                  { value: 'none', label: 'Off' },
                ]}
                value={keyAction(status.rogKey)}
                onChange={(value) => change('rogKey', 'rogKey', value)}
                disabled={pending !== null}
              />
              <Text className="mt-4 text-[11px] uppercase tracking-[2px] text-fog-500">Fan key</Text>
              <Segmented
                options={[
                  { value: 'next', label: 'Next mode' },
                  { value: 'none', label: 'Off' },
                ]}
                value={keyAction(status.fanKey)}
                onChange={(value) => change('fanKey', 'fanKey', value)}
                disabled={pending !== null}
              />
              <Text className="mt-3 text-xs leading-5 text-fog-500">
                {status.keysListening
                  ? 'Boreas is listening for both keys now.'
                  : 'Boreas is not listening for these keys. Start it on the laptop to use them.'}
              </Text>
            </Card>
          ) : null}

          {capabilities?.chargeLimit && status.battery.limit != null ? (
            <Card className="mt-4">
              <View className="flex-row items-center justify-between">
                <SectionTitle
                  icon={<BatteryCharging size={14} color="#8A94A6" />}
                  title="Charge limit"
                />
                <Text className="text-xs text-fog-400">
                  {status.battery.capacity != null ? `${status.battery.capacity}%` : '—'}
                  {status.battery.status ? ` · ${status.battery.status}` : ''}
                </Text>
              </View>
              <Text className="mt-2 text-sm leading-5 text-fog-400">
                Boreas stops charging at this level. A limit under 100 keeps the battery cooler
                on a desk.
              </Text>
              <Segmented
                options={chargeOptions(status.battery.limit)}
                value={String(status.battery.limit)}
                onChange={(value) => change('charge', 'charge', Number(value))}
                disabled={pending !== null}
              />
            </Card>
          ) : null}

          {capabilities?.gpuMode ? (
            <Card className="mt-4">
              <SectionTitle icon={<Zap size={14} color="#8A94A6" />} title="GPU mode" />
              <Segmented
                options={['eco', 'standard', 'optimized', 'ultimate', 'smart'].map((value) => ({
                  value,
                  label: modeLabel(value),
                }))}
                value={status.gpu?.toLowerCase() ?? null}
                onChange={(value) => change('gpu', 'gpu', value)}
                disabled={pending !== null}
              />
              <Text className="mt-3 text-xs leading-5 text-fog-500">
                A GPU mode change can need a logout or a reboot before it takes effect.
              </Text>
            </Card>
          ) : null}

          <View className="mt-4 flex-row items-center justify-between">
            <Text className="text-xs text-fog-500">Updated {now ?? 'never'}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Refresh tuning state"
              onPress={() => load(true)}
              disabled={refreshing}
              className="flex-row items-center px-2 py-1"
            >
              <RefreshCw size={14} color="#8A94A6" />
              <Text className="ml-1.5 text-xs text-fog-400">Refresh</Text>
            </Pressable>
          </View>

          <Text className="mt-3 text-xs leading-5 text-fog-500">
            Boreas runs on the laptop. Latch sends it fixed commands and reads the result back.
          </Text>
        </>
      )}
    </ScrollView>
    <StatusToast toast={toast} onDismiss={dismissToast} />
    </>
  );
}
