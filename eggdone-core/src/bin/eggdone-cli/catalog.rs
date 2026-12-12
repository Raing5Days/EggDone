use super::*;

pub struct Command {
    name: &'static str,
    description: &'static str,
    required: &'static str,
    optional: &'static str,
    pub write: bool,
}

const FILTERS: &str = "uuid group_uuid completed pinned priority due_date limit offset";
const SCHEDULE: &str = "due_at due_date reminder_at repeat_rule";

fn commands() -> impl Iterator<Item = Command> {
    [
        (
            "list",
            "列出可见任务，可按 UUID、分组、完成状态、置顶、重要性、本地到期日筛选",
            "",
            FILTERS,
            false,
        ),
        (
            "search",
            "在标题和备注中搜索，可附加列表筛选条件",
            "query",
            FILTERS,
            false,
        ),
        ("parse", "预览快速输入，不创建任务", "input", "", false),
        ("add", "按快速输入创建任务", "input", "group_uuid", true),
        ("update", "修改单个任务标题", "uuid title", "", true),
        (
            "complete",
            "完成任务，按重复规则创建下一次任务",
            "uuid",
            "",
            true,
        ),
        ("reopen", "取消完成", "uuid", "", true),
        ("pin", "设置置顶状态", "uuid pinned", "", true),
        (
            "due",
            "设置 UTC 毫秒到期时间，null 清除",
            "uuid due_at",
            "",
            true,
        ),
        (
            "reschedule",
            "调整日程，至少提供一个字段。指定到期时间或日期会替换原到期值",
            "uuid",
            SCHEDULE,
            true,
        ),
        (
            "reminder",
            "设置 UTC 毫秒提醒时间，null 清除",
            "uuid reminder_at",
            "",
            true,
        ),
        (
            "repeat",
            "设置重复规则，null 清除",
            "uuid repeat_rule",
            "",
            true,
        ),
        ("note", "设置任务备注，null 清除", "uuid note", "", true),
        ("priority", "设置普通 0 或重要 1", "uuid priority", "", true),
        (
            "move",
            "移入分组，null 移出分组",
            "uuid group_uuid",
            "",
            true,
        ),
        ("delete", "软删除单个任务", "uuid", "", true),
        ("restore", "恢复已删除或已归档任务", "uuid", "", true),
        ("archive", "归档单个已完成任务", "uuid", "", true),
        ("group-list", "列出分组", "", "", false),
        ("group-create", "创建分组", "name", "", true),
        ("group-rename", "重命名分组", "uuid name", "", true),
        ("group-color", "修改分组颜色", "uuid color", "", true),
        ("group-delete", "删除分组，保留任务", "uuid", "", true),
    ]
    .into_iter()
    .map(|(name, description, required, optional, write)| Command {
        name,
        description,
        required,
        optional,
        write,
    })
}

pub fn find(name: &str) -> Result<Command, String> {
    commands()
        .find(|s| s.name == name)
        .ok_or_else(|| "未知命令，请查看 help".into())
}

pub fn tools() -> Vec<Value> {
    commands().map(|c| c.tool()).collect()
}

fn field(key: &str) -> Value {
    match key {
        "pinned" | "completed" => json!({"type":"boolean"}),
        "priority" => json!({"type":"integer","enum":[0,1]}),
        "limit" | "offset" | "expected_updated_at" => json!({"type":"integer","minimum":0}),
        "due_at" | "reminder_at" => {
            json!({"type":["integer","null"],"minimum":0,"description":"UTC 毫秒"})
        }
        "due_date" => json!({"type":["string","null"],"description":"本地日期 YYYY-MM-DD"}),
        "note" | "group_uuid" => json!({"type":["string","null"]}),
        "repeat_rule" => {
            json!({"type":["string","null"],"enum":["daily","weekly","weekdays","monthly",null]})
        }
        "color" => {
            json!({"type":"string","enum":["yellow","green","blue","peach","lavender","gray"]})
        }
        "request_id" => {
            json!({"type":"string","minLength":1,"maxLength":128,"description":"同一次写入重试使用相同的唯一标识"})
        }
        _ => json!({"type":"string","minLength":1}),
    }
}

fn accepts(schema: &Value, kind: &str) -> bool {
    schema["type"] == kind
        || schema["type"]
            .as_array()
            .is_some_and(|types| types.iter().any(|v| v == kind))
}

pub fn convert(key: &str, raw: String) -> Output {
    let schema = field(key);
    if raw == "null" && accepts(&schema, "null") {
        return Ok(Value::Null);
    }
    if accepts(&schema, "string") {
        return Ok(Value::String(raw));
    }
    serde_json::from_str(&raw).map_err(|_| "需要整数或 true/false".into())
}

impl Command {
    pub fn fields(&self) -> impl Iterator<Item = &'static str> {
        self.required
            .split_whitespace()
            .chain(self.optional.split_whitespace())
    }
    pub fn tool(&self) -> Value {
        let mut properties = json!({});
        for key in self.fields() {
            properties[key] = field(key);
        }
        if self.write {
            properties["request_id"] = field("request_id");
            if self.required.starts_with("uuid") {
                properties["expected_updated_at"] = field("expected_updated_at");
            }
        }
        let required: Vec<_> = self.required.split_whitespace().collect();
        json!({"name":self.name,"description":self.description,"annotations":{"readOnlyHint":!self.write,"openWorldHint":false},"inputSchema":{"type":"object","properties":properties,"required":required,"additionalProperties":false}})
    }
    pub fn validate(&self, args: &Value) -> Result<(), String> {
        let schema = self.tool();
        for key in self.required.split_whitespace() {
            if args.get(key).is_none() {
                return Err(format!("缺少参数 {key}"));
            }
        }
        for (key, v) in args.as_object().ok_or("参数必须为对象")? {
            let s = schema["inputSchema"]["properties"]
                .get(key)
                .ok_or("未知参数")?;
            let valid = match v {
                Value::Null => accepts(s, "null"),
                Value::Bool(_) => accepts(s, "boolean"),
                Value::String(text) => {
                    accepts(s, "string")
                        && (!text.trim().is_empty() || key == "note")
                        && (key != "request_id" || text.chars().count() <= 128)
                }
                _ => accepts(s, "integer") && v.as_i64().is_some_and(|n| n >= 0),
            };
            if !valid || s["enum"].as_array().is_some_and(|items| !items.contains(v)) {
                return Err(format!("无效参数 {key}"));
            }
        }
        if self.name == "reschedule"
            && !self
                .optional
                .split_whitespace()
                .any(|k| args.get(k).is_some())
        {
            return Err("缺少日程参数".into());
        }
        Ok(())
    }
}
