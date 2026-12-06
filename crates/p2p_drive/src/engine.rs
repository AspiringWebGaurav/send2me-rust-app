use anyhow::{anyhow, Result};
use iroh::net::endpoint::Connection;
use std::path::{Path, PathBuf};
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::protocol::{DriveEvent, FileTransferHeader};

const STREAM_CHUNK_BYTES: usize = 256 * 1024;
const MAX_HEADER_BYTES: usize = 64 * 1024;

pub struct DriveEngine;

/// Extract a safe single-segment filename, stripping any directory traversal components.
pub fn sanitize_file_name(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_matches('\0');
    if trimmed.is_empty() {
        return None;
    }
    let last_segment = trimmed
        .rsplit(['/', '\\'])
        .find(|seg| !seg.is_empty())?;
    if last_segment == "." || last_segment == ".." || last_segment.contains('\0') {
        return None;
    }
    Some(last_segment.to_string())
}

/// Resolve a non-colliding destination path inside `dir`.
pub fn unique_destination_path(dir: &Path, file_name: &str) -> PathBuf {
    let candidate = dir.join(file_name);
    if !candidate.exists() {
        return candidate;
    }
    let path = Path::new(file_name);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("file");
    let ext = path.extension().and_then(|e| e.to_str());
    for idx in 1..=1000 {
        let next_name = match ext {
            Some(e) if !e.is_empty() => format!("{} ({}).{}", stem, idx, e),
            _ => format!("{} ({})", stem, idx),
        };
        let next_path = dir.join(next_name);
        if !next_path.exists() {
            return next_path;
        }
    }
    dir.join(format!("{}_{}", uuid::Uuid::new_v4(), file_name))
}

/// Remove any leftover `.send2me_drive_*.tmp` staging files from interrupted transfers.
pub fn sweep_stale_drive_temps(dir: &Path) {
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if name_str.starts_with(".send2me_drive_") && name_str.ends_with(".tmp") {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
}

impl DriveEngine {
    /// Push a file over a QUIC Uni stream with bounded chunking and clean stream finish.
    pub async fn send_file_to_guest(
        connection: &Connection,
        request_id: String,
        absolute_path: PathBuf,
    ) -> Result<()> {
        let meta = tokio::fs::metadata(&absolute_path).await?;
        if !meta.is_file() {
            return Err(anyhow!("Shared path is not a regular file"));
        }
        let file_size = meta.len();
        let file_name = absolute_path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string();

        let header = FileTransferHeader {
            request_id,
            file_size,
            file_name,
        };

        let mut send_stream = connection.open_uni().await?;

        let header_bytes = serde_json::to_vec(&header)?;
        if header_bytes.len() > MAX_HEADER_BYTES {
            return Err(anyhow!("Drive file header exceeds maximum size"));
        }
        send_stream
            .write_all(&(header_bytes.len() as u32).to_be_bytes())
            .await?;
        send_stream.write_all(&header_bytes).await?;

        let mut file = File::open(&absolute_path).await?;
        let mut buffer = vec![0u8; STREAM_CHUNK_BYTES];

        loop {
            let n = file.read(&mut buffer).await?;
            if n == 0 {
                break;
            }
            send_stream.write_all(&buffer[..n]).await?;
        }

        send_stream.finish()?;
        let _ = send_stream.stopped().await;
        Ok(())
    }

    /// Accept incoming files over QUIC Uni streams, staging to `.tmp` and atomically renaming
    /// only after full size verification.
    pub async fn accept_incoming_files(
        connection: Connection,
        download_dir: PathBuf,
        tx: tokio::sync::mpsc::UnboundedSender<DriveEvent>,
    ) -> Result<()> {
        let _ = tokio::fs::create_dir_all(&download_dir).await;
        sweep_stale_drive_temps(&download_dir);

        loop {
            let mut recv_stream = match connection.accept_uni().await {
                Ok(s) => s,
                Err(_) => break,
            };

            let dest_dir = download_dir.clone();
            let tx_clone = tx.clone();
            tokio::spawn(async move {
                let mut len_buf = [0u8; 4];
                if recv_stream.read_exact(&mut len_buf).await.is_err() {
                    return;
                }
                let len = u32::from_be_bytes(len_buf) as usize;
                if len == 0 || len > MAX_HEADER_BYTES {
                    return;
                }

                let mut payload = vec![0u8; len];
                if recv_stream.read_exact(&mut payload).await.is_err() {
                    return;
                }

                let header = match serde_json::from_slice::<FileTransferHeader>(&payload) {
                    Ok(h) => h,
                    Err(_) => return,
                };

                let safe_name = match sanitize_file_name(&header.file_name) {
                    Some(name) => name,
                    None => {
                        let _ = tx_clone.send(DriveEvent::TransferFailed {
                            file_name: header.file_name,
                            error: "Invalid filename rejected".to_string(),
                        });
                        return;
                    }
                };

                if let Err(e) = tokio::fs::create_dir_all(&dest_dir).await {
                    let _ = tx_clone.send(DriveEvent::TransferFailed {
                        file_name: safe_name,
                        error: format!("Failed to prepare download directory: {}", e),
                    });
                    return;
                }

                let tmp_name = format!(
                    ".send2me_drive_{}_{}.tmp",
                    uuid::Uuid::new_v4().simple(),
                    safe_name
                );
                let tmp_path = dest_dir.join(tmp_name);

                let receive_result: Result<u64> = async {
                    let mut file = File::create(&tmp_path).await?;
                    let mut buffer = vec![0u8; STREAM_CHUNK_BYTES];
                    let mut bytes_received: u64 = 0;

                    loop {
                        match recv_stream.read(&mut buffer).await {
                            Ok(None) => break,
                            Ok(Some(n)) => {
                                file.write_all(&buffer[..n]).await?;
                                bytes_received = bytes_received.saturating_add(n as u64);
                            }
                            Err(e) => return Err(anyhow!("Stream interrupted: {}", e)),
                        }
                    }

                    if bytes_received != header.file_size {
                        return Err(anyhow!(
                            "Incomplete transfer ({} of {} bytes received)",
                            bytes_received,
                            header.file_size
                        ));
                    }

                    file.flush().await?;
                    file.sync_data().await?;
                    drop(file);

                    let final_path = unique_destination_path(&dest_dir, &safe_name);
                    tokio::fs::rename(&tmp_path, &final_path).await?;
                    Ok(header.file_size)
                }
                .await;

                match receive_result {
                    Ok(file_size) => {
                        tracing::info!("P2P Drive Engine successfully received: {}", safe_name);
                        let _ = tx_clone.send(DriveEvent::TransferCompleted {
                            file_name: safe_name,
                            file_size,
                            is_upload: false,
                        });
                    }
                    Err(e) => {
                        let _ = tokio::fs::remove_file(&tmp_path).await;
                        tracing::warn!("P2P Drive Engine failed receiving {}: {}", safe_name, e);
                        let _ = tx_clone.send(DriveEvent::TransferFailed {
                            file_name: safe_name,
                            error: e.to_string(),
                        });
                    }
                }
            });
        }
        Ok(())
    }
}
