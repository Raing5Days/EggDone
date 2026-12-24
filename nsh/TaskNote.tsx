import { color } from "./theme";
import { computed, linkedSignal, openUrl, Text, View } from "nsh";
import { fontScale } from "./Settings";
import { noteParts } from "./noteLinks";

export function TaskNote(props: { id: number; source: string; selecting: boolean; edit: () => void }) {
  const parts = computed(() => noteParts(props.source));
  const expanded = linkedSignal(() => {
    void props.source;
    return false;
  });
  const failed = linkedSignal(() => {
    void props.source;
    return false;
  });
  const long = computed(() => {
    const text = parts().map(p => p.text).join("");
    return text.length > 72 || text.split("\n").length > 3;
  });
  async function follow(href: string) {
    if (props.selecting) return props.edit();
    try {
      failed.set(!(await openUrl(href)).opened);
    } catch {
      failed.set(true);
    }
  }
  return <View style={{ marginLeft: 36, marginRight: 6, paddingBottom: 5, gap: 3 }}>
    <Text testID={`note-${props.id}`} style={{ fontSize: 13 * fontScale(), lineHeight: 19 * fontScale(), color: color("eg-note-text"),
      numberOfLines: long() && !expanded() ? 3 : undefined }}>
      {parts().map((p, i) => p.href && !props.selecting
        ? <Text role="link" testID={`note-link-${props.id}-${i}`} accessibilityLabel={`${p.text} ${p.href}`}
            style={{ color: color("eg-link"), textDecorationLine: "underline", cursor: "pointer" }} onPress={() => follow(p.href!)}>{p.text}</Text>
        : <Text onPress={props.edit} style={{ cursor: "pointer" }}>{p.text}</Text>)}
    </Text>
    {long() && <View role="button" testID={`note-expand-${props.id}`} onPress={() => expanded.set(!expanded())}
      style={{ alignSelf: "flex-start", cursor: "pointer", paddingVertical: 3 }}>
      <Text style={{ color: color("eg-accent-ink"), fontSize: 12 }}>{expanded() ? "收起备注" : "展开备注"}</Text>
    </View>}
    {failed() && <Text role="alert" style={{ color: color("eg-danger-ink"), fontSize: 12 }}>无法打开链接，请检查默认浏览器</Text>}
  </View>;
}
