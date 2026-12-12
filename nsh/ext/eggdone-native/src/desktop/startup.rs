use serde_json::json;
use std::{env, io, path::Path};
use winreg::{enums::HKEY_CURRENT_USER, RegKey};

const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const NAME: &str = "EggDone.NSH";

fn command(exe: &Path, args: &[String]) -> Option<String> {
    let host = exe
        .file_stem()?
        .to_str()?
        .to_ascii_lowercase()
        .ends_with("windows-host");
    let mut cmd = format!("\"{}\"", exe.to_str()?);
    if args.iter().any(|a| a == "--dev-server") {
        return None;
    }
    if let Some(index) = args.iter().position(|a| a == "--bundle") {
        // The login shell starts in a different working directory.
        let bundle = std::path::absolute(args.get(index + 1)?).ok()?;
        if !bundle.is_file() {
            return None;
        }
        cmd.push_str(&format!(" --bundle \"{}\"", bundle.to_str()?));
    } else if host {
        return None;
    }
    // Windows limits Run values to 260 characters.
    (cmd.encode_utf16().count() <= 260).then_some(cmd)
}

fn optional<T>(result: io::Result<T>) -> io::Result<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn update(enabled: Option<bool>) -> io::Result<String> {
    let cmd = command(
        &env::current_exe()?,
        &env::args().skip(1).collect::<Vec<_>>(),
    );
    let user = RegKey::predef(HKEY_CURRENT_USER);
    match enabled {
        Some(true) => {
            let value = cmd
                .as_ref()
                .ok_or_else(|| io::Error::other("当前启动方式不支持登录时启动"))?;
            user.create_subkey(RUN)?.0.set_value(NAME, value)?;
        }
        Some(false) => {
            if let Some(key) =
                optional(user.open_subkey_with_flags(RUN, winreg::enums::KEY_SET_VALUE))?
            {
                optional(key.delete_value(NAME))?;
            }
        }
        None => {}
    }
    let saved: Option<String> = match optional(user.open_subkey(RUN))? {
        Some(key) => optional(key.get_value(NAME))?,
        None => None,
    };
    Ok(
        json!({"supported": cmd.is_some(), "enabled": saved.is_some(),
              "stale": saved.is_some() && saved != cmd})
        .to_string(),
    )
}

pub(super) fn configure(enabled: Option<bool>) -> Result<String, String> {
    update(enabled).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_requires_a_local_bundle_and_quotes_both_paths() {
        let host = Path::new(r"C:\My Apps\eggdone-windows-host.exe");
        assert_eq!(command(host, &[]), None);
        assert_eq!(command(host, &["--dev-server".into()]), None);
        let bundle = env::current_exe().unwrap();
        let args = [
            "--bundle".into(),
            bundle.display().to_string(),
            "--trace".into(),
        ];
        assert_eq!(
            command(host, &args),
            Some(format!(
                "\"{}\" --bundle \"{}\"",
                host.display(),
                bundle.display()
            ))
        );
        assert_eq!(
            command(Path::new(r"C:\My Apps\EggDone.exe"), &[]).as_deref(),
            Some(r#""C:\My Apps\EggDone.exe""#)
        );
    }
}
