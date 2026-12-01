use chrono::Utc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;
use sync::boot_sweeper::BootSweeper;
use sync::manifest::{FileRecord, ManifestDb, QueueRecord};
use sync::queue::SyncQueueEngine;
use sync::watcher::{FolderWatcher, IgnoreCache};
use tempfile::TempDir;

fn dummy_db(root: &std::path::Path) -> Arc<ManifestDb> {
    let db_path = root.join("test_manifest.db");
    Arc::new(ManifestDb::new(&db_path).expect("create test manifest db"))
}

#[test]
fn test_boot_sweeper_orphan_cleanup_fast_path_modify_and_delete() {
    let tmp_root = TempDir::new().expect("create temp root");
    let db_dir = TempDir::new().expect("create db temp dir");
    let sync_dir = tmp_root.path().join("sync_folder");
    std::fs::create_dir_all(sync_dir.join("docs")).unwrap();
    std::fs::create_dir_all(sync_dir.join("media")).unwrap();

    // Real dummy payload files
    let readme = sync_dir.join("docs").join("readme.txt");
    let sample = sync_dir.join("media").join("sample.bin");
    std::fs::write(&readme, b"hello send2me peer sync v1").unwrap();
    std::fs::write(&sample, vec![0xABu8; 512 * 1024]).unwrap();

    // Leftover crashed temp/orphan artifacts
    let orphan_tmp = sync_dir.join("media").join("partial.sync.tmp");
    let orphan_secret = sync_dir.join("crashed.send2me.secret");
    let orphan_unconfirmed = sync_dir.join("unconfirmed_transfer_42.mkv");
    let office_lock = sync_dir.join("docs").join("~$draft.docx");
    std::fs::write(&orphan_tmp, b"partial").unwrap();
    std::fs::write(&orphan_secret, b"secret").unwrap();
    std::fs::write(&orphan_unconfirmed, b"unconfirmed").unwrap();
    std::fs::write(&office_lock, b"lock").unwrap();

    let db = dummy_db(db_dir.path());
    BootSweeper::perform_sweep(&sync_dir, db.clone()).expect("first sweep");

    // 1. Orphaned sync/transfer temp files were wiped automatically
    assert!(!orphan_tmp.exists(), ".sync.tmp must be swept");
    assert!(!orphan_secret.exists(), ".send2me.secret must be swept");
    assert!(
        !orphan_unconfirmed.exists(),
        "unconfirmed_transfer_ must be swept"
    );
    // Non-sync office lock stays untouched on disk but ignored in DB
    assert!(office_lock.exists());

    // 2. Only the 2 real dummy files exist in ManifestDb with modified_ns + hash
    let folder_id = db
        .upsert_folder(&sync_dir.to_string_lossy(), "bonded")
        .unwrap();
    let active = db.get_all_active_files(folder_id).unwrap();
    assert_eq!(active.len(), 2);
    for rec in &active {
        assert_eq!(rec.revision, 1);
        assert!(rec.modified_ns > 0);
        assert!(rec.blake3_hash.is_some());
    }

    let queued = db.dequeue_pending(10).unwrap();
    assert_eq!(queued.len(), 2);
    for q in queued {
        assert_eq!(q.intent, "Create");
        db.remove_queue_item(&q.op_id).unwrap();
    }

    // 3. Second sweep on untouched dummy files hits O(1) fast path (0 hashes / 0 queued items)
    BootSweeper::perform_sweep(&sync_dir, db.clone()).expect("second sweep");
    assert!(db.dequeue_pending(10).unwrap().is_empty());
    let active_after = db.get_all_active_files(folder_id).unwrap();
    assert!(active_after.iter().all(|f| f.revision == 1));

    // 4. Modify both files (one different size, one exact same 512KB size with new content)
    std::thread::sleep(Duration::from_millis(25));
    std::fs::write(&readme, b"hello send2me peer sync v2 - updated content").unwrap();
    std::fs::write(&sample, vec![0xCDu8; 512 * 1024]).unwrap();

    BootSweeper::perform_sweep(&sync_dir, db.clone()).expect("modify sweep");
    let modify_queue = db.dequeue_pending(10).unwrap();
    assert_eq!(modify_queue.len(), 2);
    for q in modify_queue {
        assert_eq!(q.intent, "Modify");
        db.remove_queue_item(&q.op_id).unwrap();
    }
    let active_mod = db.get_all_active_files(folder_id).unwrap();
    assert!(active_mod.iter().all(|f| f.revision == 2));

    // 5. Delete one file on disk -> Delete intent + logical delete
    std::fs::remove_file(&readme).unwrap();
    BootSweeper::perform_sweep(&sync_dir, db.clone()).expect("delete sweep");
    let del_queue = db.dequeue_pending(10).unwrap();
    assert_eq!(del_queue.len(), 1);
    assert_eq!(del_queue[0].intent, "Delete");
    db.remove_queue_item(&del_queue[0].op_id).unwrap();

    let active_after_del = db.get_all_active_files(folder_id).unwrap();
    assert_eq!(active_after_del.len(), 1);
    assert_eq!(active_after_del[0].relative_path, "media/sample.bin");

    // 6. Explicitly wipe dummy state and verify clean temp folder
    db.reset_folder_state(&sync_dir.to_string_lossy()).unwrap();
    drop(tmp_root);
    assert!(!sync_dir.exists());
}

#[tokio::test]
async fn test_watcher_echo_suppression_and_queue_bounded_concurrency() {
    let tmp_root = TempDir::new().expect("create watcher temp root");
    let db_dir = TempDir::new().expect("create watcher db dir");
    let sync_dir = tmp_root.path().to_path_buf();

    let ignore_cache = Arc::new(IgnoreCache::new());
    let mut watcher = FolderWatcher::new(ignore_cache.clone()).expect("create watcher");
    watcher.watch(&sync_dir).expect("watch temp dir");

    // Suppress echo for a file received from a peer
    let remote_file = sync_dir.join("from_peer.bin");
    ignore_cache
        .ignore_temporarily(remote_file.clone(), Duration::from_secs(5))
        .await;
    std::fs::write(&remote_file, b"received from peer").unwrap();

    // Temp files must also be ignored
    std::fs::write(sync_dir.join("uploading.sync.tmp"), b"temp").unwrap();
    std::fs::write(sync_dir.join("~$temp.xlsx"), b"lock").unwrap();

    // Allow debounce window to settle and confirm zero events leaked
    let early = tokio::time::timeout(Duration::from_millis(800), watcher.event_receiver.recv()).await;
    assert!(early.is_err(), "ignored/temp files must not emit SyncEvents");

    // Now create a genuine local dummy file -> watcher must emit Modified/Created
    let user_file = sync_dir.join("user_document.txt");
    std::fs::write(&user_file, b"real user payload").unwrap();

    let evt = tokio::time::timeout(Duration::from_secs(4), watcher.event_receiver.recv())
        .await
        .expect("timed out waiting for user file event")
        .expect("watcher channel closed");
    let got_path = match evt {
        sync::watcher::SyncEvent::Created(p) | sync::watcher::SyncEvent::Modified(p) => p,
        other => panic!("unexpected event variant: {:?}", other),
    };
    assert_eq!(got_path.file_name().unwrap(), "user_document.txt");

    // Crash recovery + bounded SyncQueueEngine test with 8 dummy files
    let db = dummy_db(db_dir.path());
    let folder_id = db
        .upsert_folder(&sync_dir.to_string_lossy(), "bonded")
        .unwrap();
    let now = Utc::now().timestamp();

    for i in 0..8 {
        let fid = format!("file-{}", i);
        db.upsert_file(&FileRecord {
            id: fid.clone(),
            folder_id,
            relative_path: format!("batch_{}.dat", i),
            blake3_hash: Some("hash".into()),
            revision: 1,
            size: 128,
            is_deleted: false,
            modified_ns: 1000,
        })
        .unwrap();
        db.enqueue_intent(&QueueRecord {
            op_id: format!("op-{}", i),
            file_id: fid,
            target_device_id: None,
            intent: "Create".into(),
            status: if i < 2 {
                "Transferring".into()
            } else {
                "Pending".into()
            },
            retry_count: 0,
            next_retry_at: now,
        })
        .unwrap();
    }

    // Boot recovery must immediately reset the 2 crashed 'Transferring' ops to 'Pending'
    let recovered = db.reset_inflight_to_pending_on_boot().unwrap();
    assert_eq!(recovered, 2);

    let in_flight = Arc::new(AtomicUsize::new(0));
    let max_seen = Arc::new(AtomicUsize::new(0));
    let completed = Arc::new(AtomicUsize::new(0));

    let in_flight_c = in_flight.clone();
    let max_seen_c = max_seen.clone();
    let completed_c = completed.clone();

    let engine = SyncQueueEngine::new(
        (*db).clone(),
        Arc::new(move |_rec| {
            let inf = in_flight_c.clone();
            let max_s = max_seen_c.clone();
            let comp = completed_c.clone();
            Box::pin(async move {
                let cur = inf.fetch_add(1, Ordering::SeqCst) + 1;
                max_s.fetch_max(cur, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(60)).await;
                inf.fetch_sub(1, Ordering::SeqCst);
                comp.fetch_add(1, Ordering::SeqCst);
                Ok(())
            })
        }),
    );
    engine.start();

    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while completed.load(Ordering::SeqCst) < 8 && tokio::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(25)).await;
    }

    assert_eq!(completed.load(Ordering::SeqCst), 8);
    assert!(
        max_seen.load(Ordering::SeqCst) <= 4,
        "concurrency exceeded limit: {}",
        max_seen.load(Ordering::SeqCst)
    );
    assert!(db.get_all_queue_records(20).unwrap().is_empty());

    // Wipe DB + temp dir
    db.reset_folder_state(&sync_dir.to_string_lossy()).unwrap();
    db.clear_transactions().unwrap();
    drop(watcher);
    drop(tmp_root);
    drop(db_dir);
    assert!(!remote_file.exists());
}
