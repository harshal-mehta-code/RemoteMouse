//! The phone client is embedded from `dist/phone`. Make sure the directory
//! exists so `cargo check` works on a fresh clone, before `npm run build`.
fn main() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../dist/phone");
    let _ = std::fs::create_dir_all(&dir);
    println!("cargo:rerun-if-changed={}", dir.display());
}
