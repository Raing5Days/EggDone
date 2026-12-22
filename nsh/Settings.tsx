import { color } from "./theme";
import { QuickHelp } from "./QuickAdd";
import { WindowSettings } from "./WindowSettings";
import { Startup } from "./Startup";
import { DataSettings } from "./DataSettings";
import { computed, Scroll, signal, Storage, Text, View } from "nsh";
import { Shortcut } from "./Shortcut";
import { Input } from "nsh/base";
import { busy, deleteCredentials, failed, reloadSettings, save, settings, status, syncNow, testConnection } from "./sync";
import type { SyncSettings, SaveSyncSettings } from "./sync";
import { ThemeSettings } from "./ThemeSettings";
import { checkingUpdate, checkUpdate, updateError } from "./updates";

type Filter = "all" | "active" | "done" | "today" | "notes";

function editableSettings(saved: SyncSettings | null): SaveSyncSettings {
  return {
    enabled: saved?.enabled ?? false, endpoint: saved?.endpoint ?? "", region: saved?.region ?? "",
    bucket: saved?.bucket ?? "", objectKey: saved?.objectKey ?? "", pathStyle: saved?.pathStyle ?? false,
    allowHttp: saved?.allowHttp ?? false, accessKey: null, secretKey: null,
  };
}
const row = { flexDirection: "row", alignItems: "center", gap: 6 } as const;
const card = () => ({ padding: 12, gap: 10, borderRadius: 14, borderWidth: 1, borderColor: color("border"), backgroundColor: color("card") });
const button = { justifyContent: "center", alignItems: "center", height: 32, borderRadius: 8, cursor: "pointer" } as const;
const size = (n: number) => Math.round(n * fontScale());

export const fontScale = signal<number>(1);
const defaultFilter = signal<Filter | "last">("all");
const lastFilter = signal<Filter>("all");
const storageError = signal("");
const isFilter = (s: string | null): s is Filter => s === "all" || s === "active" || s === "done" || s === "today" || s === "notes";

function preference(key: string, apply: (value: string | null) => void) {
  let changed = false;
  const ready = Storage.getItem(key).then(value => {
    if (!changed) apply(value);
  }).catch(() => storageError.set("无法读取本机偏好，已使用默认值"));
  return { ready, write(value: string) {
    changed = true;
    void Storage.setItem(key, value).catch(() => storageError.set("本机偏好未保存，本次仍然生效"));
  } };
}
const scalePref = preference("fontScale", value => {
  if (value === "1.15" || value === "1.3") fontScale.set(Number(value));
});
const filterPref = preference("defaultFilter", value => {
  if (value === "last" || isFilter(value)) defaultFilter.set(value);
});
const lastPref = preference("lastFilter", value => { if (isFilter(value)) lastFilter.set(value); });
export const preferencesReady = Promise.all([scalePref.ready, filterPref.ready, lastPref.ready]);

export function initialFilter(): Filter {
  const mode = defaultFilter();
  return mode === "last" ? lastFilter() : mode;
}

export function rememberFilter(mode: Filter) {
  lastFilter.set(mode);
  lastPref.write(mode);
}

export function Settings(props: { onClose: () => void }) {
  const draft = signal<SaveSyncSettings | null>(null);
  const confirming = signal(false);
  const warning = signal("");
  const form = computed(() => draft() ?? editableSettings(settings()));
  const http = computed(() => /^http:/i.test(form().endpoint.trim()));
  const locked = computed(() => busy() || !settings());
  const ready = computed(() => !locked() && !draft() && !!settings()?.credentialsConfigured &&
    !!form().region && !!form().bucket && !!form().objectKey && (!http() || form().allowHttp));

  function change(patch: Partial<SaveSyncSettings>) {
    if (locked()) return;
    warning.set("");
    confirming.set(false);
    draft.set({ ...form(), ...patch });
  }

  async function submit() {
    if (locked() || !draft()) return;
    const data = form();
    const accessKey = data.accessKey?.trim() || null;
    const secretKey = data.secretKey || null;
    if (http() && !data.allowHttp) return warning.set("请确认允许 HTTP 明文传输，或改用 HTTPS");
    if (data.endpoint.trim() && !/^https?:\/\//i.test(data.endpoint.trim())) return warning.set("服务地址需以 https:// 或 http:// 开头");
    if (data.enabled && (!data.region.trim() || !data.bucket.trim() || !data.objectKey.trim())) return warning.set("请填写区域、存储桶和对象路径");
    if (!!accessKey !== !!secretKey) return warning.set("请同时填写访问密钥和私密密钥");
    if (data.enabled && !(accessKey || settings()?.credentialsConfigured)) return warning.set("开启自动同步前请填写密钥");
    warning.set("");
    confirming.set(false);
    if (await save({ ...data, accessKey, secretKey, allowHttp: http() && data.allowHttp })) draft.set(null);
  }

  function choice(id: string, label: string, selected: () => boolean, press: () => void) {
    return (
      <View testID={id} role="button" onPress={press} style={{ ...button, flex: 1, backgroundColor: selected() ? color("accent") : color("muted") }}
        hoverStyle={{ backgroundColor: color("eg-hover") }}>
        <Text style={{ color: selected() ? color("foreground") : color("muted-foreground"), fontSize: size(12), fontWeight: selected() ? 700 : 400 }}>{label}</Text>
      </View>
    );
  }

  function toggle(key: "enabled" | "allowHttp" | "pathStyle", label: string) {
    return (
      <View testID={`sync-${key}`} role="button" onPress={() => change({ [key]: !form()[key] })}
        style={{ ...row, minHeight: 28, cursor: "pointer" }}>
        <Text style={{ flex: 1, fontSize: size(13), color: key === "allowHttp" ? color("destructive") : color("foreground") }}>{label}</Text>
        <View style={{ ...row, width: 36, height: 21, padding: 3, borderRadius: 11,
          justifyContent: form()[key] ? "flex-end" : "flex-start", backgroundColor: form()[key] ? color("primary") : color("eg-switch-off") }}>
          <View style={{ width: 15, height: 15, borderRadius: 8, backgroundColor: color("eg-thumb") }} />
        </View>
      </View>
    );
  }

  function field(key: "endpoint" | "region" | "bucket" | "objectKey" | "accessKey" | "secretKey", label: string, hint: string) {
    return (
      <View style={{ gap: 4, flexGrow: 1, minWidth: 0 }}>
        <Text style={{ fontSize: size(12), color: color("muted-foreground") }}>{label}</Text>
        <View style={{ ...row, paddingHorizontal: 9, borderRadius: 8, borderColor: color("border"), borderWidth: 1, backgroundColor: color("eg-field") }}
          focusWithinStyle={{ borderColor: color("ring") }}>
          <Input testID={`sync-${key}`} value={form()[key] ?? ""} placeholder={hint} readonly={locked()} masked={key === "secretKey"}
            style={{ height: 32, flex: 1, minWidth: 0, color: color("foreground"), fontSize: size(13), placeholderColor: color("eg-placeholder") }}
            onChange={e => change(key === "endpoint" ? { endpoint: e.value, allowHttp: false } : { [key]: e.value })} />
        </View>
      </View>
    );
  }

  function action(id: string, label: string, enabled: () => boolean, press: () => void, destructive = false) {
    return (
      <View testID={`sync-${id}`} role="button" onPress={() => { if (enabled()) press(); }}
        style={{ ...button, flex: 1, opacity: enabled() ? 1 : 0.5, backgroundColor: destructive ? color("eg-danger-bg") : id === "save" ? color("primary") : color("secondary") }}>
        <Text style={{ fontSize: size(12), fontWeight: 700, color: destructive ? color("destructive") : id === "save" ? color("primary-foreground") : color("foreground") }}>{label}</Text>
      </View>
    );
  }

  return (
    <View testID="settings" style={{ flex: 1, backgroundColor: color("background") }}>
      <View desktop={{ windowDrag: true }} style={{ ...row, paddingHorizontal: 16, paddingVertical: 10, gap: 12 }}>
        <View testID="settings-back" role="button" onPress={props.onClose} style={{ ...button, paddingHorizontal: 12, backgroundColor: color("secondary") }}
          hoverStyle={{ backgroundColor: color("eg-button-hover") }}>
          <Text style={{ color: color("foreground"), fontSize: size(13) }}>‹ 返回</Text>
        </View>
        <Text style={{ color: color("foreground"), fontSize: size(18), fontWeight: 800 }}>设置</Text>
      </View>
      <Scroll testID="settings-scroll" style={{ flex: 1 }} contentStyle={{ paddingHorizontal: 16, paddingBottom: 20, gap: 12 }}>
        <ThemeSettings scale={fontScale} />
        <View style={card()}>
          <View style={row}>
            <Text style={{ flex: 1, color: color("foreground"), fontWeight: 700, fontSize: size(14) }}>应用更新</Text>
            <Text style={{ color: color("muted-foreground"), fontSize: size(12) }}>NSH 安全更新</Text>
          </View>
          <View style={row}>
            <View testID="sync-check-update" role="button" disabled={checkingUpdate()} onPress={() => { void checkUpdate(); }}
              style={{ ...button, flex: 1, opacity: checkingUpdate() ? 0.5 : 1, backgroundColor: color("secondary") }}>
              <Text style={{ fontSize: size(12), fontWeight: 700, color: color("foreground") }}>{checkingUpdate() ? "正在检查…" : "检查更新"}</Text>
            </View>
          </View>
          {!!updateError() && <Text role="alert" style={{ color: color("destructive"), fontSize: size(12) }}>{updateError()}</Text>}
        </View>
        <View style={card()}>
          <Text style={{ color: color("foreground"), fontWeight: 700, fontSize: size(14) }}>字号</Text>
          <View style={row}>
            {([1, 1.15, 1.3] as const).map((scale, i) => choice(`font-${scale}`, ["标准", "较大", "大"][i], () => fontScale() === scale,
              () => { fontScale.set(scale); scalePref.write(String(scale)); }))}
          </View>
          <Text style={{ color: color("foreground"), fontWeight: 700, fontSize: size(14) }}>默认筛选</Text>
          <View style={row}>
            {(["all", "active", "today", "done", "last"] as const).map((mode, i) => choice(`default-${mode}`, ["全部", "待办", "今天", "已完成", "上次"][i],
              () => defaultFilter() === mode, () => { defaultFilter.set(mode); filterPref.write(mode); }))}
          </View>
          <Shortcut scale={fontScale} />
          {!!storageError() && <Text style={{ color: color("destructive"), fontSize: size(12) }}>{storageError()}</Text>}
        </View>
        <View style={card()}>
          <View style={row}>
            <Text style={{ flex: 1, color: color("foreground"), fontSize: size(16), fontWeight: 800 }}>云同步</Text>
            <Text style={{ color: color("muted-foreground"), fontSize: size(12) }}>AWS S3 / MinIO</Text>
          </View>
          {!settings() && failed() && <View style={row}>{action("reload", "重新读取配置", () => !busy(), reloadSettings)}</View>}
          {toggle("enabled", "启用同步（自动同步任务和分组）")}
          {field("endpoint", "服务地址 · Endpoint", "AWS S3 留空，MinIO 填完整地址")}
          {http() && toggle("allowHttp", "我同意使用不安全的 HTTP 明文传输")}
          <View style={{ ...row, gap: 10 }}>
            <View style={{ flex: 1, minWidth: 0 }}>{field("region", "区域 · Region", "us-east-1")}</View>
            <View style={{ flex: 1, minWidth: 0 }}>{field("bucket", "存储桶 · Bucket", "my-bucket")}</View>
          </View>
          {field("objectKey", "对象路径 · Object Key", "eggdone/todos.json")}
          {toggle("pathStyle", "路径式访问（MinIO 常用）")}
          <View style={{ height: 1, backgroundColor: color("border") }} />
          {!!settings()?.credentialsConfigured && <Text style={{ color: color("muted-foreground"), fontSize: size(12) }}>已保存凭据，两项均留空可沿用原密钥</Text>}
          {field("accessKey", "访问密钥 · Access Key", "Access Key ID")}
          {field("secretKey", "私密密钥 · Secret Key", "Secret Access Key")}
          <Text testID="sync-status" style={{ fontSize: size(12), color: warning() || failed() ? color("destructive") : color("muted-foreground") }}>
            {warning() || (busy() ? status() || "处理中…" : failed() ? status() : !settings() ? "正在读取同步配置…" : draft() ? "有未保存的更改，请先保存再测试或同步" : status() || (ready() ? "配置已保存" : "请先填写并保存同步配置"))}
          </Text>
          <View style={row}>
            {action("save", "保存配置", () => !locked() && !!draft(), submit)}
            {action("test", "测试连接", ready, testConnection)}
            {action("now", "立即同步", () => ready() && form().enabled, syncNow)}
          </View>
          {!!settings()?.credentialsConfigured && (confirming() ? (
            <View style={{ gap: 8 }}>
              <Text style={{ color: color("destructive"), fontSize: size(12) }}>删除本机凭据后，需重新填写密钥才能同步。</Text>
              <View style={row}>
                {action("cancel", "取消", () => !busy(), () => confirming.set(false))}
                {action("confirm", "确认删除", () => !locked(), async () => { if (await deleteCredentials()) confirming.set(false); }, true)}
              </View>
            </View>
          ) : <View style={row}>{action("delete", "删除本机凭据", () => !locked(), () => confirming.set(true), true)}</View>)}
        </View>
        <View style={card()}><WindowSettings scale={fontScale} /><Startup scale={fontScale} /></View>
        <DataSettings scale={fontScale} />
        <View style={card()}><QuickHelp /></View>
      </Scroll>
    </View>
  );
}
