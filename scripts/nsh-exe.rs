use std::{env, fs, io, path::PathBuf, process::ExitCode};

// NSH resolves asset:/ URLs and the Windows icon from filesystem paths.
fn cache_images() -> io::Result<PathBuf> {
    let base =
        env::var_os("LOCALAPPDATA").ok_or_else(|| io::Error::other("Missing LOCALAPPDATA"))?;
    let dir = PathBuf::from(base).join(ID).join("images");
    for &(name, bytes) in FILES {
        let path = dir.join(name);
        if fs::read(&path).as_deref().ok() != Some(bytes) {
            fs::create_dir_all(
                path.parent()
                    .ok_or_else(|| io::Error::other("Invalid asset"))?,
            )?;
            fs::write(path, bytes)?;
        }
    }
    Ok(dir)
}

fn portable() -> ExitCode {
    use nsh_platform_windows::{
        AppOptions, AppSource, AssetBase, Bundle, Limits, fatal_error, run_app,
    };
    let dir = match cache_images() {
        Ok(dir) => dir,
        Err(err) => {
            fatal_error(&format!("Cannot prepare EggDone icons: {err}"));
            return ExitCode::FAILURE;
        }
    };
    // SAFETY: NSH compiles this embedded bytecode with the runner's pinned QuickJS version.
    let mut bundle =
        match unsafe { Bundle::bytecode(CODE.to_vec()) }.with_capabilities_json(Some(POLICY)) {
            Ok(bundle) => bundle,
            Err(err) => {
                fatal_error(&err);
                return ExitCode::FAILURE;
            }
        };
    bundle.app_id = Some(ID.into());
    let options = AppOptions {
        app_id: ID.into(),
        title: NAME.into(),
        single_instance: SINGLE_INSTANCE,
        limits: Limits::standalone(),
        login_item: true,
        icon: Some(dir.join("icon.ico")),
        asset_base: Some(AssetBase::Directory(dir.join("assets"))),
        ..AppOptions::default()
    };
    run_app(AppSource::Bundle(bundle), options)
}
