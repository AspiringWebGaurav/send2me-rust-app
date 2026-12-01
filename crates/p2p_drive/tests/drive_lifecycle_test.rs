use p2p_drive::engine::{sanitize_file_name, sweep_stale_drive_temps, unique_destination_path};
use p2p_drive::DriveManager;
use tokio::sync::mpsc;

#[test]
fn test_sanitize_file_name_blocks_traversal_and_empty() {
    assert_eq!(sanitize_file_name("../secret.txt").as_deref(), Some("secret.txt"));
    assert_eq!(
        sanitize_file_name("C:\\Users\\evil\\..\\payload.exe").as_deref(),
        Some("payload.exe")
    );
    assert_eq!(sanitize_file_name("report.pdf").as_deref(), Some("report.pdf"));
    assert_eq!(sanitize_file_name(".."), None);
    assert_eq!(sanitize_file_name("."), None);
    assert_eq!(sanitize_file_name(""), None);
    assert_eq!(sanitize_file_name("   "), None);
}

#[test]
fn test_unique_destination_and_temp_sweep() {
    let root = std::env::temp_dir().join(format!("s2m_drive_test_{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&root).unwrap();

    let first = unique_destination_path(&root, "movie.mkv");
    assert_eq!(first, root.join("movie.mkv"));
    std::fs::write(&first, b"abc").unwrap();

    let second = unique_destination_path(&root, "movie.mkv");
    assert_eq!(second, root.join("movie (1).mkv"));

    let stale_tmp = root.join(".send2me_drive_1234_movie.mkv.tmp");
    let keep_file = root.join("movie.mkv");
    std::fs::write(&stale_tmp, b"partial").unwrap();

    sweep_stale_drive_temps(&root);
    assert!(!stale_tmp.exists());
    assert!(keep_file.exists());

    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn test_drive_manager_room_and_file_lifecycle() {
    let root = std::env::temp_dir().join(format!("s2m_drive_mgr_{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&root).unwrap();

    let db_path = root.join("drive.db");
    let dl_dir = root.join("downloads");
    let sample_file = root.join("hello.txt");
    let subdir = root.join("subdir");
    std::fs::write(&sample_file, b"hello drive").unwrap();
    std::fs::create_dir_all(&subdir).unwrap();

    let (tx, _rx) = mpsc::unbounded_channel();
    let mgr = DriveManager::new(db_path, tx).unwrap();

    mgr.set_download_dir(dl_dir.clone()).await;
    assert_eq!(mgr.get_download_dir().await, dl_dir);

    assert!(!mgr.state.read().await.is_online);
    mgr.start_room().await;
    assert!(mgr.state.read().await.is_online);

    // Reject directory sharing cleanly
    assert!(mgr.add_virtual_file(subdir).await.is_err());

    // Add file and verify deduplication on same path
    let meta1 = mgr.add_virtual_file(sample_file.clone()).await.unwrap();
    let meta2 = mgr.add_virtual_file(sample_file).await.unwrap();
    assert_eq!(meta1.id, meta2.id);
    assert_eq!(mgr.state.read().await.files.len(), 1);

    mgr.remove_virtual_file(&meta1.id).await.unwrap();
    assert!(mgr.state.read().await.files.is_empty());

    mgr.close_room().await;
    assert!(!mgr.state.read().await.is_online);

    let _ = std::fs::remove_dir_all(&root);
}
