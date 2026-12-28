fn main() {
    println!("cargo:rustc-check-cfg=cfg(lycheecut_windows_static_check)");
    if std::env::var("LYCHEECUT_WINDOWS_STATIC_CHECK").as_deref() == Ok("1")
        && std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
    {
        // Windows target source checks do not need icon/resource linking or a
        // generated desktop context. Release packaging deliberately leaves the
        // normal tauri-build path untouched.
        println!("cargo:rustc-cfg=lycheecut_windows_static_check");
        println!("cargo:rustc-check-cfg=cfg(desktop)");
        println!("cargo:rustc-cfg=desktop");
        println!(
            "cargo:rustc-env=TAURI_ENV_TARGET_TRIPLE={}",
            std::env::var("TARGET").unwrap_or_default()
        );
        return;
    }
    tauri_build::build()
}
