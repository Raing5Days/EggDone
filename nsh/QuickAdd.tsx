import { color } from "./theme";
import { computed, Text, View } from "nsh";
import { Todos } from "eggdone-native";
import type { Todo, TodoGroup } from "./types";
import { dueLabel } from "./DuePicker";

const repeat = { daily: "每天", weekly: "每周", monthly: "每月", weekdays: "工作日" };
export function quickPreview(draft: () => string, groups: () => TodoGroup[]) {
  return computed(() => {
    const title = draft().trim();
    const known = groups();
    if (!title) return null;
    const result: Todo & { error?: string } = JSON.parse(Todos.dispatch(JSON.stringify({ op: "parse", title })));
    if (result.error) return { label: result.error, error: true, group: null };
    if (result.title === title) return null;
    const due = dueLabel(result);
    const reminder = result.reminder_at == null ? "" : dueLabel({ ...result, due_at: result.reminder_at, completed: true });
    const sameDay = result.due_at != null && result.reminder_at != null &&
      new Date(result.due_at).toDateString() === new Date(result.reminder_at).toDateString();
    const label = [result.title, result.priority && "重要", known.find(g => g.uuid === result.group_uuid)?.name,
      due, result.repeat_rule && repeat[result.repeat_rule],
      reminder && `提醒 ${sameDay ? reminder.slice(-5) : reminder}`].filter(Boolean).join(" · ");
    return { label, error: false, group: result.group_uuid };
  });
}

export function QuickHelp() {
  const examples: string[] = JSON.parse(Todos.dispatch('{"op":"syntax"}'));
  return <View style={{ gap: 6 }}>
    <Text style={{ color: color("foreground"), fontWeight: 700, fontSize: 15 }}>快捷输入与本地接口</Text>
    <Text style={{ color: color("muted-foreground"), fontSize: 13 }}>用空格分开各项。! 标记重要，# 指定已有分组。点“用原文”跳过解析。</Text>
    {Array.isArray(examples) && examples.slice(0, 5).map(example => <Text style={{ color: color("eg-accent-ink"), fontSize: 13 }}>{example}</Text>)}
    <Text style={{ color: color("muted-foreground"), fontSize: 13 }}>方向键选择任务，空格切换完成状态，回车编辑。拖动标题可在同类任务内排序。</Text>
    <Text style={{ color: color("foreground"), fontSize: 13 }}>命令行　eggdone-cli schema（供脚本调用）</Text>
    <Text style={{ color: color("foreground"), fontSize: 13 }}>MCP　eggdone-cli mcp --stdio（供 AI 客户端调用）</Text>
    <Text style={{ color: color("foreground"), fontSize: 13 }}>HTTP　eggdone-cli http（供本机第三方自动化使用）</Text>
  </View>;
}
