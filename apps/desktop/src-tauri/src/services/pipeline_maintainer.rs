use std::sync::Arc;
use std::time::Duration;
use tokio::time;
use transfer::stream::StreamMessage;
use tokio::io::AsyncWriteExt;

/// Spawns a background task that ensures a continuous connection to all bonded devices.
pub fn spawn(
    sync_manager: Arc<tokio::sync::RwLock<sync::manager::SyncManager>>,
    network_manager: Arc<network::network_manager::NetworkManager>,
    cached_settings: Arc<tokio::sync::RwLock<crate::services::settings_service::AppSettings>>,
) {
    tauri::async_runtime::spawn(async move {
        let sync_notify = crate::services::settings_service::get_sync_runtime_notify();
        
        loop {
            let sync_enabled = cached_settings.read().await.enable_folder_sync;
            let bonded_devices = {
                let manager = sync_manager.read().await;
                manager.bonded_devices.clone()
            };

            if !sync_enabled || bonded_devices.is_empty() {
                tokio::select! {
                    _ = sync_notify.notified() => {}
                    _ = time::sleep(Duration::from_secs(60)) => {}
                }
                continue;
            }

            // 2. Try connecting and sending a heartbeat to each bonded device over send2me-sync/1
            for device in bonded_devices {
                let network_manager = network_manager.clone();
                
                tauri::async_runtime::spawn(async move {
                    tracing::debug!("Pipeline maintainer checking bonded device: {}", device.node_id);
                    match tokio::time::timeout(
                        Duration::from_secs(4),
                        network_manager.connect_sync(&device.node_id),
                    )
                    .await
                    {
                        Ok(Ok(conn)) => {
                            match conn.open_bi().await {
                                Ok((mut send_stream, mut _recv_stream)) => {
                                    let ping_msg = StreamMessage::Ping;
                                    if let Ok(bytes) = serde_json::to_vec(&ping_msg) {
                                        let _ = send_stream.write_u32(bytes.len() as u32).await;
                                        if let Err(e) = send_stream.write_all(&bytes).await {
                                            tracing::debug!("Failed to send heartbeat ping to {}: {}", device.node_id, e);
                                        } else {
                                            tracing::debug!("Heartbeat ping sent successfully to {}", device.node_id);
                                        }
                                        let _ = send_stream.flush().await;
                                        let _ = send_stream.finish();
                                    }
                                }
                                Err(e) => {
                                    tracing::debug!("Failed to open bi-stream for heartbeat to {}: {}", device.node_id, e);
                                }
                            }
                        }
                        _ => {
                            tracing::debug!("Bonded device {} unreachable during heartbeat", device.node_id);
                        }
                    }
                });
            }

            tokio::select! {
                _ = sync_notify.notified() => {}
                _ = time::sleep(Duration::from_secs(30)) => {}
            }
        }
    });
}
