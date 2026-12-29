fn main() {
    println!("cargo:rustc-check-cfg=cfg(ilve_locked)");
    println!("cargo:rerun-if-changed=../locked");
    if std::path::Path::new("../locked/locked").try_exists().expect("Cannot check Ilve lock") {
        println!("cargo:rustc-cfg=ilve_locked");
    }
    tauri_build::build();
}
