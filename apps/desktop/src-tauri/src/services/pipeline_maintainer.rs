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
        
        let _ = cached_settings;
        loop {
            let (bonded_devices, pending_unbinds) = {
                let manager = sync_manager.read().await;
                (manager.bonded_devices.clone(), manager.pending_unbinds.clone())
            };

            // Deliver any queued offline unbinds when peers return online
            for unbind_node_id in pending_unbinds {
                let net_clone = network_manager.clone();
                let sm_clone = sync_manager.clone();
                let my_node_id = net_clone.node_id().to_string();
                tauri::async_runtime::spawn(async move {
                    if let Ok(Ok(conn)) = tokio::time::timeout(Duration::from_secs(4), net_clone.connect(&unbind_node_id)).await {
                        if let Ok((mut send, mut recv)) = conn.open_bi().await {
                            let req = StreamMessage::FolderSyncUnbind { node_id: my_node_id };
                            if let Ok(bytes) = serde_json::to_vec(&req) {
                                let _ = send.write_u32(bytes.len() as u32).await;
                                let _ = send.write_all(&bytes).await;
                                let _ = send.flush().await;
                            }
                            let _ = send.finish();
                            let mut buf = [0u8; 1];
                            let _ = recv.read(&mut buf).await;
                            let mut manager = sm_clone.write().await;
                            manager.remove_pending_unbind(&unbind_node_id);
                        }
                    }
                });
            }

            if bonded_devices.is_empty() {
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
