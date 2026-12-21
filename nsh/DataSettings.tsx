import { color } from "./theme";
import { Picker, signal, Text, View } from "nsh";
import { Todos } from "eggdone-native";
import { refreshTasks } from "./runtime";

export const pickingFile = signal(false);

type Changes = { added: number; updated: number; deleted: number };
type Preview = { token: string; todos: Changes; groups: Changes };
const row = { flexDirection: "row", gap: 6 } as const;

function summary(label: string, counts?: Changes) {
  return counts ? `${label}  新增 ${counts.added} · 更新 ${counts.updated} · 删除标记 ${counts.deleted}` : "";
}

export function DataSettings(props: { scale?: () => number } = {}) {
  const size = (n: number) => Math.round(n * (props.scale?.() ?? 1));
  const busy = signal(false);
  const message = signal("");
  const failed = signal(false);
  const preview = signal<(Preview & { name: string; content: string }) | null>(null);

  async function run(op: "export" | "backup" | "preview" | "confirm") {
    if (busy()) return;
    busy.set(true);
    failed.set(false);
    message.set("");
    try {
      if (op === "preview") {
        pickingFile.set(true);
        const [picked] = await Picker.pickFiles({
          filters: [{ name: "EggDone JSON", extensions: ["json"] }], maxSize: 16 * 1024 * 1024,
        });
        if (!picked) return;
        if (!picked.file) throw new Error("请选择不超过 16 MiB 的 JSON 文件");
        const content = await picked.file.text();
        const result: Preview = JSON.parse(await Todos.exchange(JSON.stringify({ op, content })));
        if ([result.todos, result.groups].every(c => !c.added && !c.updated && !c.deleted)) {
          message.set("预览完成，任务和分组均无变更");
          return;
        }
        preview.set({ ...result, name: picked.name, content });
      } else if (op === "confirm") {
        const pending = preview();
        if (!pending) return;
        preview.set(null);
        await Todos.exchange(JSON.stringify({ op, token: pending.token, content: pending.content }));
        message.set("已合并任务和分组");
        refreshTasks(true);
      } else {
        const result: { path: string } = JSON.parse(await Todos.exchange(JSON.stringify({ op })));
        message.set(`已保存到 ${result.path}`);
      }
    } catch (e) {
      failed.set(true);
      message.set(e instanceof Error ? e.message : String(e));
    } finally {
      pickingFile.set(false);
      busy.set(false);
    }
  }

  function action(id: string, label: string, press: () => void) {
    return (
      <View testID={`data-${id}`} role="button" onPress={() => { if (!busy()) press(); }}
        style={{ flex: 1, height: 32, alignItems: "center", justifyContent: "center", cursor: "pointer",
          borderRadius: 8, backgroundColor: id === "confirm" ? color("accent") : color("muted"), opacity: busy() ? 0.5 : 1 }}
        hoverStyle={{ backgroundColor: color("eg-hover") }}>
        <Text style={{ color: color("foreground"), fontSize: size(12) }}>{label}</Text>
      </View>
    );
  }

  return (
    <View style={{ padding: 12, gap: 10, borderRadius: 14, borderWidth: 1, borderColor: color("border"), backgroundColor: color("card") }}>
      <Text style={{ color: color("foreground"), fontSize: size(16), fontWeight: 800 }}>数据与备份</Text>
      <Text style={{ color: color("muted-foreground"), fontSize: size(12) }}>JSON 仅包含任务和分组，不含笔记。SQLite 快照保存整个本地数据库（含笔记）。文件未加密，默认保存到下载目录，若不可用则使用文档目录。</Text>
      {preview() ? (
        <View style={{ gap: 6 }}>
          <Text style={{ color: color("foreground"), fontSize: size(13) }}>导入预览 · {preview()?.name}</Text>
          <Text style={{ color: color("foreground"), fontSize: size(12) }}>{summary("任务", preview()?.todos)}</Text>
          <Text style={{ color: color("foreground"), fontSize: size(12) }}>{summary("分组", preview()?.groups)}</Text>
          <Text style={{ color: color("destructive"), fontSize: size(12) }}>按 UUID 合并，优先保留较新的记录。删除标记也会生效。便签、笔记和附件将跳过。</Text>
          <View style={row}>
            {action("cancel", "取消", () => preview.set(null))}
            {action("confirm", "确认合并", () => run("confirm"))}
          </View>
        </View>
      ) : (
        <View style={row}>
          {action("export", "导出 JSON", () => run("export"))}
          {action("import", "导入 JSON", () => run("preview"))}
          {action("backup", "数据库快照", () => run("backup"))}
        </View>
      )}
      {(busy() || !!message()) && <Text testID="data-status" style={{ color: failed() ? color("destructive") : color("muted-foreground"), fontSize: size(12) }}>
        {busy() ? "处理中…" : message()}
      </Text>}
    </View>
  );
}
