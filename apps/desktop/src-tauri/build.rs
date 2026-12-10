fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&[
                "set_badge_count",
                "show_notification",
                "open_external",
                "open_preview",
                "preview_action",
                "begin_download",
                "append_download_chunk",
                "finish_download",
                "download_url",
            ]),
        ),
    )
    .expect("failed to run tauri-build");
}
