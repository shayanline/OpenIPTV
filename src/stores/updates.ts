import { create } from "zustand";
import { APP_VERSION } from "../meta";
import { androidCommand } from "../services/android";
import { whenIdle } from "../services/idle";
import { readJSON, write } from "../services/store";
import {
  channelVersion,
  checkDue,
  compareVersions,
  currentUpdateChannel,
  fetchManifest,
  isVersion,
  resolveUpdateChannel,
  updatesSupported,
} from "../services/updates";
import { useSettings } from "./settings";

export type UpdateStatus = "unknown" | "checking" | "current" | "available" | "failed";
export type UpdateTrigger = "startup" | "manual";

interface SavedUpdates {
  checkedAt?: number;
  version?: string;
  notes?: string[];
  ignoredVersion?: string;
}

interface UpdateState {
  status: UpdateStatus;
  /** The newer version for this installation's channel, or null when it is up to date. */
  latest: string | null;
  notes: string[];
  checkedAt?: number;
  /** Only this release is silenced. The available update and its dot remain visible. */
  ignoredVersion: string | null;
  /** An update is waiting at this launch and the viewer asked to be told with a message. */
  prompt: boolean;
  check: (trigger: UpdateTrigger) => Promise<void>;
  showPrompt: () => void;
  dismissPrompt: () => void;
  ignoreUpdate: () => void;
}

const KEY = "openiptv.updates";
let inflight: Promise<void> | null = null;

function loadSaved(): SavedUpdates {
  const raw = readJSON<unknown>(KEY, {});
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const saved = raw as Record<string, unknown>;
  return {
    ...(typeof saved.checkedAt === "number" && saved.checkedAt > 0
      ? { checkedAt: saved.checkedAt }
      : {}),
    ...(isVersion(saved.version) ? { version: saved.version } : {}),
    ...(isVersion(saved.ignoredVersion) ? { ignoredVersion: saved.ignoredVersion } : {}),
    ...(Array.isArray(saved.notes)
      ? { notes: saved.notes.filter((note): note is string => typeof note === "string") }
      : {}),
  };
}

function initialState() {
  const saved = loadSaved();
  const newer = saved.version && compareVersions(saved.version, APP_VERSION) > 0;
  return {
    status: (newer ? "available" : saved.checkedAt ? "current" : "unknown") as UpdateStatus,
    latest: newer ? (saved.version as string) : null,
    notes: newer ? (saved.notes ?? []) : [],
    checkedAt: saved.checkedAt,
    ignoredVersion: saved.ignoredVersion ?? null,
  };
}

function save(state: Pick<UpdateState, "checkedAt" | "latest" | "notes" | "ignoredVersion">) {
  write(
    KEY,
    JSON.stringify({
      checkedAt: state.checkedAt,
      ...(state.latest ? { version: state.latest, notes: state.notes } : {}),
      ...(state.ignoredVersion ? { ignoredVersion: state.ignoredVersion } : {}),
    }),
  );
}

export const useUpdates = create<UpdateState>((set, get) => ({
  ...initialState(),
  prompt: false,

  check(trigger) {
    if (inflight) return inflight;
    const previous = get().status;
    set({ status: "checking" });
    inflight = (async () => {
      try {
        const channel = await resolveUpdateChannel();
        if (!channel) throw new Error("No update channel");
        if (channel === "play") {
          save({ latest: null, notes: [], ignoredVersion: null });
          set({
            status: "unknown",
            latest: null,
            notes: [],
            checkedAt: undefined,
            ignoredVersion: null,
            prompt: false,
          });
          if (trigger === "manual") androidCommand({ action: "store" });
          return;
        }
        const manifest = await fetchManifest();
        const version = channelVersion(manifest, channel);
        const latest = version && compareVersions(version, APP_VERSION) > 0 ? version : null;
        const notes = latest ? manifest.notes : [];
        const checkedAt = Date.now();
        const ignoredVersion = get().ignoredVersion;
        save({ checkedAt, latest, notes, ignoredVersion });
        set({
          status: latest ? "available" : "current",
          latest,
          notes,
          checkedAt,
          prompt:
            (!!latest &&
              latest !== ignoredVersion &&
              (get().prompt ||
                (trigger === "startup" && useSettings.getState().updateMode === "notify"))),
        });
      } catch {
        // A startup check fails silently and the next launch tries again.
        set({ status: trigger === "startup" ? previous : "failed" });
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  },

  showPrompt() {
    if (
      currentUpdateChannel() !== "play" &&
      get().latest &&
      get().latest !== get().ignoredVersion &&
      useSettings.getState().updateMode === "notify"
    )
      set({ prompt: true });
  },

  dismissPrompt: () => set({ prompt: false }),

  ignoreUpdate() {
    const state = get();
    if (!state.latest) return;
    save({ ...state, ignoredVersion: state.latest });
    set({ ignoredVersion: state.latest, prompt: false });
  },
}));

/** The dot on Settings stays for as long as an update is available, unless checks are off. */
export function useUpdateBadge(): boolean {
  const mode = useSettings((state) => state.updateMode);
  const play = currentUpdateChannel() === "play";
  return useUpdates((state) => !play && mode !== "off" && !!state.latest);
}

/**
 * The launch step. The network check runs silently at most once a day, while an update already
 * found is announced again at every launch unless that release was ignored. Both wait for
 * the first picture to settle and then for idle time, so neither competes with tuning or a key press.
 */
export function scheduleStartupUpdateCheck(delay = 8000): () => void {
  if (!updatesSupported() || useSettings.getState().updateMode === "off") return () => {};
  let cancelled = false;
  let cancelIdle = () => {};
  const timer = window.setTimeout(() => {
    cancelIdle = whenIdle(() => {
      void resolveUpdateChannel().then(
        (channel) => {
          if (cancelled || !channel || useSettings.getState().updateMode === "off") return;
          const updates = useUpdates.getState();
          if (channel === "play" || checkDue(updates.checkedAt, Date.now()))
            void updates.check("startup");
          else updates.showPrompt();
        },
        () => {},
      );
    }, 10_000);
  }, delay);
  return () => {
    cancelled = true;
    window.clearTimeout(timer);
    cancelIdle();
  };
}
