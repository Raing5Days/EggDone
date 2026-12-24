import { cleanup, effect, signal, untracked } from "nsh";
import { currentWindow } from "nsh/desktop";
import { Todos } from "eggdone-native";

export interface SyncSettings {
  enabled: boolean;
  endpoint: string;
  region: string;
  bucket: string;
  objectKey: string;
  pathStyle: boolean;
  allowHttp: boolean;
  credentialsConfigured: boolean;
}
export interface SaveSyncSettings extends Omit<SyncSettings, "credentialsConfigured"> {
  accessKey: string | null;
  secretKey: string | null;
}

export const settings = signal<SyncSettings | null>(null);
export const busy = signal(false);
export const status = signal("");
export const failed = signal(false);
let refresh: (() => void) | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let etag: string | null = null;
let dirty = false;
let retries = 0;

async function call<T>(op: string, config?: SaveSyncSettings): Promise<T> {
  return JSON.parse(await Todos.cloud(JSON.stringify({ op, config })));
}

function enabled() {
  const config = settings();
  return config?.enabled && config.credentialsConfigured;
}

function schedule(delay: number) {
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (!enabled()) return;
    if (busy()) schedule(1000);
    else void syncNow();
  }, delay);
}

export function changed() {
  dirty = true;
  retries = 0;
  if (enabled()) schedule(4000);
}

async function perform(label: string, operation: () => Promise<void>, retrySync = false) {
  if (busy()) return false;
  busy.set(true);
  if (label) {
    status.set(label);
    failed.set(false);
  }
  try {
    await operation();
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    status.set(message);
    failed.set(true);
    if (retrySync && enabled() && /超时|网络|连接 S3 服务失败|error sending request|timed out/i.test(message) && retries < 2) {
      schedule([1500, 3000][retries++]);
    }
    return false;
  } finally {
    busy.set(false);
  }
}

async function configure(op: "settings" | "save" | "delete", config?: SaveSyncSettings) {
  const ok = await perform("正在读取同步配置…", async () => {
    const next = await call<SyncSettings>(op, config);
    clearTimeout(timer);
    etag = null;
    retries = 0;
    settings.set(next);
    status.set(op === "delete" ? "已删除凭据并关闭同步" : op === "save" ? "同步配置已保存" : "");
  });
  if (ok && enabled()) schedule(op === "save" ? 4000 : 0);
  return ok;
}

export const reloadSettings = () => configure("settings");
export const save = (config: SaveSyncSettings) => configure("save", config);
export const deleteCredentials = () => configure("delete");
export const testConnection = () => perform("正在测试连接…", async () => {
  status.set((await call<{ message: string }>("test")).message);
});

async function transfer() {
  clearTimeout(timer);
  dirty = false;
  status.set("正在同步任务和分组…");
  try {
    const result = await call<{ tasks: number; groups: number; etag: string | null }>("sync");
    etag = result.etag;
    retries = 0;
    failed.set(false);
    status.set(`已同步 ${result.tasks} 条任务、${result.groups} 个分组`);
  } catch (error) {
    dirty = true;
    throw error;
  } finally {
    // Local merge may have succeeded even when the conditional PUT failed.
    refresh?.();
  }
}

export const syncNow = () => perform("正在同步…", transfer, true);

function checkRemote() {
  if (!enabled() || busy()) return;
  void perform("", async () => {
    if (dirty || !etag || (await call<{ etag: string | null }>("head")).etag !== etag) {
      await transfer();
    }
  }, true);
}

export function startSync(reload: () => void) {
  refresh = reload;
  const load = setTimeout(reloadSettings, 0);
  return () => {
    clearTimeout(timer);
    clearTimeout(load);
    refresh = undefined;
  };
}

export function watchFocus() {
  const panel = currentWindow();
  effect(() => {
    if (!panel.state()?.focused) return;
    // Defer the remote check past panel entrance animation so show() stays responsive.
    const initial = setTimeout(() => untracked(checkRemote), 300);
    const poll = setInterval(checkRemote, 60_000);
    cleanup(() => {
      clearTimeout(initial);
      clearInterval(poll);
    });
  });
}
